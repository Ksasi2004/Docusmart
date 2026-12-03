import json
import re
import uuid
from pathlib import Path
from decimal import Decimal, InvalidOperation
from datetime import datetime
from email.parser import BytesParser
from email.policy import default
from urllib.parse import urlsplit, unquote
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import mysql.connector
from ocr_service import process_invoice


DB_CONFIG = {
    "host": "localhost",
    "user": "root",
    "password": "Sasikumar@2004",
    "database": "docusmart"
}

BASE_DIR = Path(__file__).resolve().parent
UPLOAD_DIR = BASE_DIR / "uploads"
UPLOAD_DIR.mkdir(exist_ok=True)

MAX_FILE_SIZE = 10 * 1024 * 1024
MAX_REQUEST_SIZE = MAX_FILE_SIZE + 1024 * 1024

ALLOWED_EXTENSIONS = {".pdf", ".jpg", ".jpeg", ".png"}


# ---------------- DATABASE ----------------

def get_connection():
    return mysql.connector.connect(**DB_CONFIG)


def ensure_schema():
    """Add the structured OCR column without changing existing records."""
    connection = get_connection()
    cursor = connection.cursor()

    try:
        cursor.execute("""
            SELECT COUNT(*)
            FROM INFORMATION_SCHEMA.COLUMNS
            WHERE TABLE_SCHEMA = %s
              AND TABLE_NAME = 'documents'
              AND COLUMN_NAME = 'extracted_data'
        """, (DB_CONFIG["database"],))

        exists = cursor.fetchone()[0]

        if not exists:
            cursor.execute("""
                ALTER TABLE documents
                ADD COLUMN extracted_data LONGTEXT NULL
            """)
            connection.commit()
            print("Database updated: extracted_data column added.")

    finally:
        cursor.close()
        connection.close()


# ---------------- HELPERS ----------------

def convert_ocr_date(value):
    if not value:
        return None

    formats = [
        "%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y",
        "%m/%d/%Y", "%m-%d-%Y", "%d/%m/%y",
        "%d-%m-%y"
    ]

    for fmt in formats:
        try:
            return datetime.strptime(str(value).strip(), fmt).date()
        except ValueError:
            pass

    return None


def safe_decimal(value):
    try:
        amount = Decimal(
            str(value if value not in (None, "") else "0")
        ).quantize(Decimal("0.01"))

        if not amount.is_finite() or amount < 0:
            raise InvalidOperation

        return amount

    except (InvalidOperation, ValueError):
        raise ValueError("Enter a valid non-negative amount")


def json_object(value):
    """Convert stored JSON text into a Python dictionary."""
    if isinstance(value, dict):
        return value

    if isinstance(value, str):
        try:
            result = json.loads(value)
            return result if isinstance(result, dict) else {}
        except json.JSONDecodeError:
            return {}

    return {}


def send_file_error(handler, message, status=400):
    handler.send_json({"success": False, "message": message}, status)


# ---------------- REQUEST HANDLER ----------------

class DocuSmartHandler(BaseHTTPRequestHandler):

    def send_json(self, data, status=200):
        body = json.dumps(
            data,
            default=str,
            ensure_ascii=False
        ).encode("utf-8")

        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header(
            "Access-Control-Allow-Methods",
            "GET, POST, PUT, DELETE, OPTIONS"
        )
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header(
            "Access-Control-Allow-Methods",
            "GET, POST, PUT, DELETE, OPTIONS"
        )
        self.end_headers()

    def read_json_body(self, maximum=1024 * 1024):
        length = int(self.headers.get("Content-Length", "0"))

        if length <= 0 or length > maximum:
            raise ValueError("Invalid request size")

        return json.loads(self.rfile.read(length).decode("utf-8"))

    # ---------------- GET ----------------

    def do_GET(self):
        path = urlsplit(self.path).path

        if path == "/api/health":
            self.send_json({
                "success": True,
                "message": "DocuSmart Python Backend is running",
                "ocr": "Enabled",
                "structured_extraction": "Enabled"
            })
            return

        if path == "/api/documents":
            connection = None
            cursor = None

            try:
                connection = get_connection()
                cursor = connection.cursor(dictionary=True)

                cursor.execute("""
                    SELECT *
                    FROM documents
                    ORDER BY created_at DESC
                """)

                rows = cursor.fetchall()

                for row in rows:
                    row["extracted_data"] = json_object(
                        row.get("extracted_data")
                    )

                self.send_json({
                    "success": True,
                    "count": len(rows),
                    "documents": rows
                })

            except Exception as error:
                print("GET documents error:", repr(error))
                self.send_json({
                    "success": False,
                    "message": "Could not load documents"
                }, 500)

            finally:
                if cursor:
                    cursor.close()
                if connection and connection.is_connected():
                    connection.close()

            return

        match = re.fullmatch(r"/api/documents/(\d+)", path)

        if match:
            connection = None
            cursor = None

            try:
                connection = get_connection()
                cursor = connection.cursor(dictionary=True)

                cursor.execute(
                    "SELECT * FROM documents WHERE id = %s",
                    (int(match.group(1)),)
                )

                doc = cursor.fetchone()

                if not doc:
                    self.send_json({
                        "success": False,
                        "message": "Document not found"
                    }, 404)
                else:
                    doc["extracted_data"] = json_object(
                        doc.get("extracted_data")
                    )

                    self.send_json({
                        "success": True,
                        "document": doc
                    })

            except Exception as error:
                print("GET single document error:", repr(error))
                self.send_json({
                    "success": False,
                    "message": "Could not retrieve document"
                }, 500)

            finally:
                if cursor:
                    cursor.close()
                if connection and connection.is_connected():
                    connection.close()

            return

        match = re.fullmatch(r"/api/files/([^/]+)", path)

        if match:
            filename = unquote(match.group(1))

            if not re.fullmatch(
                r"[0-9a-fA-F-]{36}\.(pdf|jpg|jpeg|png)",
                filename
            ):
                send_file_error(self, "Invalid file name", 400)
                return

            file_path = (UPLOAD_DIR / filename).resolve()

            if (
                file_path.parent != UPLOAD_DIR.resolve()
                or not file_path.is_file()
            ):
                send_file_error(self, "File not found", 404)
                return

            content_type = {
                ".pdf": "application/pdf",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
                ".png": "image/png"
            }.get(file_path.suffix.lower(), "application/octet-stream")

            try:
                body = file_path.read_bytes()

                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Content-Disposition", "inline")
                self.end_headers()
                self.wfile.write(body)

            except Exception as error:
                print("File serving error:", repr(error))
                send_file_error(self, "Could not open file", 500)

            return

        send_file_error(self, "API endpoint not found", 404)

    # ---------------- POST / UPLOAD ----------------

    def do_POST(self):
        if urlsplit(self.path).path != "/api/documents":
            send_file_error(self, "API endpoint not found", 404)
            return

        saved_path = None
        connection = None
        cursor = None

        try:
            content_type = self.headers.get("Content-Type", "")

            if "multipart/form-data" not in content_type.lower():
                raise ValueError("Use the upload form")

            length = int(self.headers.get("Content-Length", "0"))

            if length <= 0 or length > MAX_REQUEST_SIZE:
                self.send_json({
                    "success": False,
                    "message": "Request too large. Maximum file size is 10 MB."
                }, 413)
                return

            raw = self.rfile.read(length)

            message = BytesParser(policy=default).parsebytes(
                b"Content-Type: " + content_type.encode("utf-8") +
                b"\r\nMIME-Version: 1.0\r\n\r\n" + raw
            )

            if not message.is_multipart():
                raise ValueError("Invalid upload form")

            fields = {}
            uploaded = None
            original = None

            for part in message.iter_parts():
                name = part.get_param(
                    "name",
                    header="content-disposition"
                )
                filename = part.get_filename()
                payload = part.get_payload(decode=True) or b""

                if name == "file" and filename:
                    uploaded = payload
                    original = filename
                elif name:
                    fields[name] = payload.decode(
                        "utf-8", errors="replace"
                    ).strip()

            if not uploaded or not original:
                raise ValueError("Please select a file")

            if len(uploaded) > MAX_FILE_SIZE:
                self.send_json({
                    "success": False,
                    "message": "File must not exceed 10 MB"
                }, 413)
                return

            original_name = original.replace("\\", "/").split("/")[-1]
            extension = Path(original_name).suffix.lower()

            if extension not in ALLOWED_EXTENSIONS:
                raise ValueError("Only PDF, JPG, JPEG and PNG are allowed")

            signatures = {
                ".pdf": uploaded.startswith(b"%PDF"),
                ".jpg": uploaded.startswith(b"\xff\xd8\xff"),
                ".jpeg": uploaded.startswith(b"\xff\xd8\xff"),
                ".png": uploaded.startswith(b"\x89PNG\r\n\x1a\n")
            }

            if not signatures[extension]:
                raise ValueError("File content does not match its extension")

            supplier = fields.get("supplier") or None
            amount = safe_decimal(fields.get("amount", "0"))
            date_text = fields.get("invoiceDate") or None
            invoice_date = None

            if date_text:
                try:
                    invoice_date = datetime.strptime(
                        date_text, "%Y-%m-%d"
                    ).date()
                except ValueError:
                    raise ValueError("Invalid invoice date")

            stored_name = str(uuid.uuid4()) + extension
            saved_path = UPLOAD_DIR / stored_name
            saved_path.write_bytes(uploaded)
            relative_path = "uploads/" + stored_name

            # OCR + structured extraction
            invoice_number = None
            ocr_text = ""
            extracted_data = {}
            ocr_status = "Failed"

            try:
                print("Starting OCR:", original_name)

                result = process_invoice(str(saved_path))
                details = result.get("details", {})

                invoice_number = details.get("invoice_number")
                ocr_text = details.get("raw_text", "") or ""
                extracted_data = details.get("extracted_data", {}) or {}

                if not supplier:
                    supplier = details.get("supplier")

                if not invoice_date:
                    invoice_date = convert_ocr_date(
                        details.get("invoice_date")
                    )

                if amount == 0 and details.get("amount") is not None:
                    amount = safe_decimal(details["amount"])

                ocr_status = "Completed"
                print("OCR completed:", original_name)

            except Exception as error:
                print("OCR processing error:", repr(error))

            # Synchronize main database fields into structured data.
            extracted_data.update({
                "supplier": supplier,
                "invoice_number": invoice_number,
                "invoice_date": (
                    invoice_date.isoformat() if invoice_date else None
                ),
                "amount": float(amount)
            })

            # Duplicate detection
            if supplier and invoice_number:
                connection = get_connection()
                cursor = connection.cursor(dictionary=True)

                cursor.execute("""
                    SELECT id, file_name
                    FROM documents
                    WHERE LOWER(TRIM(supplier)) = LOWER(TRIM(%s))
                      AND LOWER(TRIM(invoice_number)) = LOWER(TRIM(%s))
                    LIMIT 1
                """, (supplier, invoice_number))

                duplicate = cursor.fetchone()
                cursor.close()
                cursor = None
                connection.close()
                connection = None

                if duplicate:
                    saved_path.unlink(missing_ok=True)
                    saved_path = None

                    self.send_json({
                        "success": False,
                        "duplicate": True,
                        "message": (
                            "Possible duplicate invoice. It matches "
                            f"document ID {duplicate['id']} "
                            f"({duplicate['file_name']})."
                        )
                    }, 409)
                    return

            connection = get_connection()
            cursor = connection.cursor()

            cursor.execute("""
                INSERT INTO documents
                (
                    file_name, supplier, invoice_date, amount,
                    status, file_type, file_path, invoice_number,
                    ocr_text, ocr_status, extracted_data
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """, (
                original_name,
                supplier,
                invoice_date,
                amount,
                "Pending",
                "PDF" if extension == ".pdf" else "Image",
                relative_path,
                invoice_number,
                ocr_text,
                ocr_status,
                json.dumps(extracted_data, ensure_ascii=False)
            ))

            document_id = cursor.lastrowid
            connection.commit()

            self.send_json({
                "success": True,
                "message": "Document uploaded and OCR processing finished.",
                "document_id": document_id,
                "ocr_status": ocr_status,
                "extracted_details": extracted_data
            }, 201)

        except ValueError as error:
            if connection:
                connection.rollback()
            if saved_path and saved_path.exists():
                saved_path.unlink()
            send_file_error(self, str(error), 400)

        except Exception as error:
            if connection:
                connection.rollback()
            if saved_path and saved_path.exists():
                saved_path.unlink()

            print("POST upload error:", repr(error))
            send_file_error(self, "Upload failed. Check backend terminal.", 500)

        finally:
            if cursor:
                cursor.close()
            if connection and connection.is_connected():
                connection.close()

    # ---------------- PUT / UPDATE AND REVIEW ----------------

    def do_PUT(self):
        match = re.fullmatch(
            r"/api/documents/(\d+)",
            urlsplit(self.path).path
        )

        if not match:
            send_file_error(self, "API endpoint not found", 404)
            return

        connection = None
        cursor = None

        try:
            document_id = int(match.group(1))
            data = self.read_json_body()

            if not isinstance(data, dict):
                raise ValueError("Invalid update data")

            supplier = str(data.get("supplier") or "").strip() or None
            invoice_number = (
                str(data.get("invoice_number") or "").strip() or None
            )

            date_text = data.get("invoice_date")
            invoice_date = None

            if date_text:
                try:
                    invoice_date = datetime.strptime(
                        str(date_text), "%Y-%m-%d"
                    ).date()
                except ValueError:
                    raise ValueError("Date must use YYYY-MM-DD")

            amount = safe_decimal(data.get("amount", "0"))

            connection = get_connection()
            cursor = connection.cursor(dictionary=True)

            cursor.execute(
                "SELECT * FROM documents WHERE id = %s",
                (document_id,)
            )
            existing = cursor.fetchone()

            if not existing:
                self.send_json({
                    "success": False,
                    "message": "Document not found"
                }, 404)
                return

            if supplier and invoice_number:
                cursor.execute("""
                    SELECT id
                    FROM documents
                    WHERE id <> %s
                      AND LOWER(TRIM(supplier)) = LOWER(TRIM(%s))
                      AND LOWER(TRIM(invoice_number)) = LOWER(TRIM(%s))
                    LIMIT 1
                """, (document_id, supplier, invoice_number))

                duplicate = cursor.fetchone()

                if duplicate:
                    self.send_json({
                        "success": False,
                        "duplicate": True,
                        "message": (
                            "These details match another invoice "
                            f"(document ID {duplicate['id']})."
                        )
                    }, 409)
                    return

            extracted_data = json_object(existing.get("extracted_data"))

            # Preserve other extracted fields and update edited values.
            supplied_extracted = data.get("extracted_data", {})

            if isinstance(supplied_extracted, dict):
                extracted_data.update(supplied_extracted)

            extracted_data.update({
                "supplier": supplier,
                "invoice_number": invoice_number,
                "invoice_date": (
                    invoice_date.isoformat() if invoice_date else None
                ),
                "amount": float(amount)
            })

            mark_reviewed = bool(data.get("mark_reviewed", False))
            new_status = "Reviewed" if mark_reviewed else existing.get("status", "Pending")

            cursor.execute("""
                UPDATE documents
                SET supplier = %s,
                    invoice_number = %s,
                    invoice_date = %s,
                    amount = %s,
                    status = %s,
                    extracted_data = %s
                WHERE id = %s
            """, (
                supplier,
                invoice_number,
                invoice_date,
                amount,
                new_status,
                json.dumps(extracted_data, ensure_ascii=False),
                document_id
            ))

            connection.commit()

            self.send_json({
                "success": True,
                "message": "Document details saved.",
                "document_id": document_id,
                "extracted_data": extracted_data
            })

        except ValueError as error:
            if connection:
                connection.rollback()
            send_file_error(self, str(error), 400)

        except Exception as error:
            if connection:
                connection.rollback()
            print("PUT document error:", repr(error))
            send_file_error(self, "Could not update document details", 500)

        finally:
            if cursor:
                cursor.close()
            if connection and connection.is_connected():
                connection.close()

    # ---------------- DELETE ----------------

    def do_DELETE(self):
        match = re.fullmatch(
            r"/api/documents/(\d+)",
            urlsplit(self.path).path
        )

        if not match:
            send_file_error(self, "API endpoint not found", 404)
            return

        connection = None
        cursor = None

        try:
            document_id = int(match.group(1))
            connection = get_connection()
            cursor = connection.cursor(dictionary=True)

            cursor.execute(
                "SELECT file_path FROM documents WHERE id = %s",
                (document_id,)
            )
            row = cursor.fetchone()

            if not row:
                self.send_json({
                    "success": False,
                    "message": "Document not found"
                }, 404)
                return

            cursor.execute(
                "DELETE FROM documents WHERE id = %s",
                (document_id,)
            )
            connection.commit()

            relative = (row.get("file_path") or "").replace("\\", "/")
            candidate = (BASE_DIR / relative).resolve()

            if (
                candidate.parent == UPLOAD_DIR.resolve()
                and candidate.is_file()
            ):
                candidate.unlink()

            self.send_json({
                "success": True,
                "message": "Document and stored file deleted."
            })

        except Exception as error:
            if connection:
                connection.rollback()
            print("DELETE document error:", repr(error))
            send_file_error(self, "Could not delete document", 500)

        finally:
            if cursor:
                cursor.close()
            if connection and connection.is_connected():
                connection.close()


# ---------------- START SERVER ----------------

if __name__ == "__main__":
    ensure_schema()

    server = ThreadingHTTPServer(
        ("127.0.0.1", 8000),
        DocuSmartHandler
    )

    print("DocuSmart Backend running at http://127.0.0.1:8000")
    print("OCR: Tesseract | Database: MySQL | Structured extraction: Enabled")

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer stopped")
        server.server_close()