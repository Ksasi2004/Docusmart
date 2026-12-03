
import re
import json
import sys
from pathlib import Path
from datetime import datetime
from io import BytesIO

import pymupdf
import pytesseract
from PIL import Image, ImageOps

pytesseract.pytesseract.tesseract_cmd = (
    r"C:\Program Files\Tesseract-OCR\tesseract.exe"
)


def read_document(file_path):
    path = Path(file_path)

    if not path.exists():
        raise FileNotFoundError(f"File not found: {file_path}")

    extension = path.suffix.lower()

    if extension == ".pdf":
        pdf = pymupdf.open(str(path))
        pages = []

        try:
            for page in pdf:
                text = page.get_text().strip()

                if len(text) < 20:
                    pixmap = page.get_pixmap(dpi=250)
                    image = Image.open(
                        BytesIO(pixmap.tobytes("png"))
                    )
                    text = pytesseract.image_to_string(
                        image, lang="eng"
                    )

                pages.append(text)
        finally:
            pdf.close()

        return "\n".join(pages)

    if extension in (".jpg", ".jpeg", ".png"):
        image = Image.open(path)
        image = ImageOps.grayscale(image)
        image = ImageOps.autocontrast(image)
        return pytesseract.image_to_string(image, lang="eng")

    raise ValueError("Unsupported document format")


def clean_value(value):
    if not value:
        return None

    value = re.sub(r"\s+", " ", value).strip()
    value = value.strip(" :|-–—'‘’“”")
    return value or None


def find_first(patterns, text, flags=re.IGNORECASE):
    for pattern in patterns:
        match = re.search(pattern, text, flags)

        if match:
            return clean_value(match.group(1))

    return None


def normalize_date(value):
    if not value:
        return None

    value = value.strip().replace("‘", "").replace("’", "")

    formats = [
        "%Y-%m-%d",
        "%d/%m/%Y",
        "%d-%m-%Y",
        "%m/%d/%Y",
        "%m-%d-%Y",
        "%d/%m/%y",
        "%d-%m-%y",
        "%d %B %Y",
        "%d %b %Y",
        "%B %d, %Y",
        "%b %d, %Y"
    ]

    for fmt in formats:
        try:
            return datetime.strptime(value, fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass

    return value


def extract_document_details(text):
    lines = [
        clean_value(line)
        for line in text.splitlines()
        if clean_value(line)
    ]

    lower = text.lower()

    # Document type
    if re.search(r"\b(invoice|tax invoice|bill)\b", lower):
        document_type = "Invoice"
    elif re.search(r"\b(receipt|payment receipt)\b", lower):
        document_type = "Receipt"
    elif re.search(r"\b(offer letter|internship offer|employment offer)\b", lower):
        document_type = "Offer Letter"
    elif re.search(r"\b(certificate|certification)\b", lower):
        document_type = "Certificate"
    else:
        document_type = "General Document"

    # Reference number
    reference_number = find_first([
        r"\b(?:reference|ref\.?|verification\s+id)\s*(?:number|no\.?|#)?\s*[:\-]?\s*([A-Z0-9][A-Z0-9/_-]{3,})",
        r"\b(?:invoice|bill)\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9/_-]+)"
    ], text)

    invoice_number = find_first([
        r"\b(?:invoice|bill)\s*(?:no\.?|number|#)\s*[:\-]?\s*([A-Z0-9][A-Z0-9/_-]+)"
    ], text)

    # Dates
    date_pattern = (
        r"(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}"
        r"|\d{4}-\d{2}-\d{2}"
        r"|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}"
        r"|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})"
    )

    issue_date_raw = find_first([
        r"(?:issued|issue date|letter date|dated)\s*[:\-‘']*\s*" + date_pattern,
        r"(?:invoice\s*)?date\s*[:\-]?\s*" + date_pattern
    ], text)

    issue_date = normalize_date(issue_date_raw)

    # Email
    email = find_first([
        r"\b([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})\b"
    ], text)

    # Candidate/person after "To"
    person_name = None

    for index, line in enumerate(lines):
        if re.fullmatch(r"to", line, re.IGNORECASE):
            for candidate in lines[index + 1:index + 4]:
                if "@" not in candidate and len(candidate) > 2:
                    if not re.search(r"\b(subject|dear)\b", candidate, re.I):
                        person_name = candidate
                        break
            break

    # Company / supplier
    company = find_first([
        r"\b(?:company|supplier|vendor|issued by)\s*[:\-]\s*([A-Za-z0-9 &.,'-]+)"
    ], text)

    # CHANGE 1: Detect company name using its website domain.
    # Example: logicveda.in -> LogicVeda
    if not company:
        domain_match = re.search(
            r"\b([a-z0-9-]+)\.(?:com|in|org|net)\b",
            text,
            re.IGNORECASE
        )

        if domain_match:
            domain_name = domain_match.group(1)

            # Preserve the original capitalization if the brand
            # also appears elsewhere in the document.
            brand_match = re.search(
                rf"\b{re.escape(domain_name)}\b",
                text,
                re.IGNORECASE
            )

            if brand_match:
                company = clean_value(brand_match.group(0))
            else:
                company = domain_name.title()

    # Fallback: check the first few lines
    if not company:
        for line in lines[:12]:
            candidate = re.sub(r"^[^A-Za-z]+", "", line)
            candidate = re.sub(r"\s*[®©™]\s*$", "", candidate).strip()

            if (
                len(candidate) >= 3
                and not re.search(
                    r"(pune|india|support@|https?://|www\.|talent|internships|executed copy)",
                    candidate,
                    re.I
                )
                and not re.fullmatch(r"[\d\s\-/:.]+", candidate)
            ):
                company = candidate
                break

    # Job / internship role
    role = find_first([
        r"\bposition\s+of\s+([A-Za-z][A-Za-z &/-]{2,60}?)(?:\s+at\b|[.,\n])",
        r"\brole\s*[:\-]\s*([A-Za-z][A-Za-z &/-]{2,60})",
        r"\bsubject\s*:\s*offer of internship\s*[—-]\s*([^\n]+)"
    ], text)

    # CHANGE 2: Extract only the duration value.
    # Example: Duration 2Months -> 2Months
    duration = find_first([
        r"\bduration\s*[:\-]?\s*(\d+\s*(?:months?|weeks?|years?))",
        r"\bfor\s+(?:a\s+period\s+of\s+)?(\d+\s*(?:months?|weeks?|years?))"
    ], text)

    if duration:
        duration = duration.strip()

    # Work mode
    work_mode = find_first([
        r"\bwork\s*mode\s*[:\-]?\s*(Remote|Hybrid|On[- ]?site)"
    ], text)

    if not work_mode:
        if re.search(r"\bremote\b", text, re.I):
            work_mode = "Remote"
        elif re.search(r"\bhybrid\b", text, re.I):
            work_mode = "Hybrid"
        elif re.search(r"\bon[- ]?site\b", text, re.I):
            work_mode = "On-site"

    # Reporting person
    reporting_to = find_first([
        r"\breporting\s*(?:to)?\s*[:\-]?\s*([A-Za-z][A-Za-z .'-]+?)(?:\s*\(|\n|,|$)"
    ], text)

    # Invoice amount
    amount = None

    amount_matches = re.findall(
        r"(?:grand\s*total|invoice\s*total|total\s*amount|"
        r"amount\s*payable|net\s*payable|total)"
        r"\s*[:\-]?\s*(?:₹|Rs\.?|INR|\$)?\s*"
        r"([\d,]+(?:\.\d{1,2})?)",
        text,
        re.IGNORECASE
    )

    if amount_matches:
        try:
            amount = float(amount_matches[-1].replace(",", ""))
        except ValueError:
            amount = None

    # Invoice supplier fallback
    supplier = company

    if not supplier and document_type in ("Invoice", "Receipt"):
        ignored = ("invoice", "receipt", "bill", "tax", "date", "phone", "email")

        for line in lines[:10]:
            if (
                len(line) >= 3
                and not any(word in line.lower() for word in ignored)
                and not re.fullmatch(r"[\d\s\-/:.]+", line)
            ):
                supplier = line
                break

    details = {
        "document_type": document_type,
        "company": company,
        "supplier": supplier,
        "reference_number": reference_number,
        "invoice_number": invoice_number,
        "issue_date": issue_date,
        "invoice_date": issue_date if document_type in ("Invoice", "Receipt") else None,
        "amount": amount,
        "person_name": person_name,
        "email": email,
        "role": role,
        "duration": duration,
        "work_mode": work_mode,
        "reporting_to": reporting_to
    }

    # Remove empty values from the structured dictionary.
    extracted_data = {
        key: value
        for key, value in details.items()
        if value not in (None, "")
    }

    return {
        **details,
        "extracted_data": extracted_data,
        "key_values": extracted_data,
        "raw_text": text
    }


def process_invoice(file_path):
    text = read_document(file_path)
    details = extract_document_details(text)

    return {
        "success": True,
        "message": "Document processed successfully",
        "details": details
    }


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print("Usage: python ocr_service.py <file_path>")
        sys.exit(1)

    result = process_invoice(sys.argv[1])
    print(json.dumps(result, indent=4, ensure_ascii=False))
