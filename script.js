"use strict";

const API_URL = "http://127.0.0.1:8000";
const SETTINGS_KEY = "docuSmartSettings";

let documents = [];
let selectedFile = null;
let activeDocumentId = null;

const $ = id => document.getElementById(id);


// ======================================================
// GENERAL HELPERS
// ======================================================

function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[ch]);
}


function formatCurrency(value) {
    return new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        maximumFractionDigits: 2
    }).format(Number(value) || 0);
}


function formatDate(value) {
    if (!value) return "—";

    const d = new Date(
        String(value).slice(0, 10) + "T00:00:00"
    );

    return Number.isNaN(d.getTime())
        ? String(value)
        : d.toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric"
        });
}


function parseExtractedData(value) {
    if (value && typeof value === "object") {
        return value;
    }

    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value);

            return parsed && typeof parsed === "object"
                ? parsed
                : {};

        } catch {
            return {};
        }
    }

    return {};
}


function getExtractedValue(data, keys) {
    for (const key of keys) {
        const value = data?.[key];

        if (
            value !== null &&
            value !== undefined &&
            String(value).trim() !== ""
        ) {
            return value;
        }
    }

    return "";
}


// ======================================================
// NORMALISE DOCUMENT DATA
// ======================================================

function normaliseDocument(doc) {
    const extracted = parseExtractedData(
        doc.extracted_data
    );

    const extractedSupplier = getExtractedValue(
        extracted,
        [
            "supplier",
            "company",
            "company_name",
            "supplier_name",
            "organization",
            "organisation"
        ]
    );

    const extractedInvoiceNumber = getExtractedValue(
        extracted,
        [
            "invoice_number",
            "reference_number",
            "reference_id",
            "invoice_no",
            "document_number"
        ]
    );

    const extractedDate = getExtractedValue(
        extracted,
        [
            "invoice_date",
            "issue_date",
            "document_date",
            "date"
        ]
    );

    const extractedAmount = getExtractedValue(
        extracted,
        [
            "amount",
            "total_amount",
            "invoice_amount",
            "total",
            "grand_total"
        ]
    );

    const supplier =
        doc.supplier || extractedSupplier || "";

    const invoiceNumber =
        doc.invoice_number || extractedInvoiceNumber || "";

    const date =
        doc.invoice_date || extractedDate || "";

    let amount = Number(doc.amount || 0);

    if (
        amount === 0 &&
        extractedAmount !== "" &&
        Number(extractedAmount) !== 0
    ) {
        amount = Number(extractedAmount) || 0;
    }

    return {
        id: Number(doc.id),
        name: doc.file_name || "Unnamed document",
        supplier: String(supplier),
        invoiceNumber: String(invoiceNumber),
        date: date ? String(date).slice(0, 10) : "",
        amount: amount,
        status: doc.status || "Pending",
        type: doc.file_type || "Unknown",
        filePath: doc.file_path || "",
        ocrStatus: doc.ocr_status || "Pending",
        extractedData: extracted
    };
}


// ======================================================
// API REQUEST
// ======================================================

async function apiRequest(url, options = {}) {
    const response = await fetch(
        `${API_URL}${url}`,
        options
    );

    let data;

    try {
        data = await response.json();

    } catch {
        throw new Error(
            `Server returned an invalid response (${response.status}).`
        );
    }

    if (!response.ok || data.success === false) {
        throw new Error(
            data.message || `Request failed (${response.status})`
        );
    }

    return data;
}


// ======================================================
// BACKEND CONNECTION
// ======================================================

async function testBackend() {
    try {
        const data = await apiRequest("/api/health");

        console.log(
            "DocuSmart backend connected:",
            data
        );

    } catch (error) {
        console.error(
            "Backend connection failed:",
            error
        );

        if ($("uploadMessage")) {
            $("uploadMessage").textContent =
                "Backend unavailable. Start python server.py in the backend folder.";
        }
    }
}


// ======================================================
// NAVIGATION
// ======================================================

const navLinks = document.querySelectorAll(".nav-link");

const pageSections = document.querySelectorAll(
    ".page-section"
);


function showPage(pageId) {

    // Correct element existence check.
    if (!$(pageId)) return;

    pageSections.forEach(section => {
        section.classList.toggle(
            "active-page",
            section.id === pageId
        );
    });

    navLinks.forEach(link => {
        link.classList.toggle(
            "active",
            link.dataset.target === pageId
        );
    });

    const activeLink = document.querySelector(
        `.nav-link[data-target="${pageId}"]`
    );

    if ($("currentPageName")) {
        $("currentPageName").textContent =
            activeLink
                ? activeLink.textContent.trim()
                : pageId;
    }

    document.querySelector(".main-content")?.scrollTo({
        top: 0,
        behavior: "smooth"
    });

    history.replaceState(
        null,
        "",
        `#${pageId}`
    );

    if (pageId === "documents") {
        renderDocuments();
    }

    if (pageId === "invoice-register") {
        renderInvoiceRegister();
    }

    if (pageId === "reports") {
        renderReports();
    }
}


navLinks.forEach(link => {
    link.addEventListener("click", event => {
        event.preventDefault();

        showPage(link.dataset.target);
    });
});


document.querySelectorAll("[data-go]").forEach(button => {
    button.addEventListener("click", () => {
        showPage(button.dataset.go);
    });
});


const initialPage = location.hash.slice(1);

showPage(
    $(initialPage)
        ? initialPage
        : "dashboard"
);


// ======================================================
// LOAD DOCUMENTS
// ======================================================

async function loadDocuments() {
    try {
        const data = await apiRequest("/api/documents");

        documents = (data.documents || [])
            .map(normaliseDocument);

        refreshDashboard();

        console.log(
            "Documents loaded from MySQL:",
            documents
        );

    } catch (error) {
        console.error(
            "Could not load documents:",
            error
        );

        if ($("documentTable")) {
            $("documentTable").innerHTML = `
                <tr>
                    <td colspan="7">
                        ${escapeHTML(error.message)}
                    </td>
                </tr>
            `;
        }

        if ($("invoiceRegisterTable")) {
            $("invoiceRegisterTable").innerHTML = `
                <tr>
                    <td colspan="7">
                        ${escapeHTML(error.message)}
                    </td>
                </tr>
            `;
        }
    }
}


// ======================================================
// STATUS BADGES
// ======================================================

function badge(text, kind) {
    return `
        <span class="status-pill ${kind}">
            ${escapeHTML(text)}
        </span>
    `;
}


// ======================================================
// DOCUMENT TABLE
// ======================================================

function documentRow(item, actions = false) {
    const fileClass =
        item.type === "Image"
            ? "file-mini image"
            : "file-mini";

    const typeLabel =
        item.type === "Image"
            ? "IMG"
            : item.type === "PDF"
                ? "PDF"
                : item.type;

    const reviewBadge =
        item.status === "Reviewed"
            ? badge("Reviewed", "processed")
            : badge("Pending", "pending");

    const ocrBadge =
        item.ocrStatus === "Completed"
            ? badge("OCR done", "processed")
            : item.ocrStatus === "Failed"
                ? badge("OCR failed", "pending")
                : badge("OCR pending", "pending");

    return `
        <tr>
            <td>
                <div class="file-cell">
                    <span class="${fileClass}">
                        ${escapeHTML(typeLabel)}
                    </span>

                    ${escapeHTML(item.name)}
                </div>
            </td>

            <td>
                ${escapeHTML(
                    item.supplier || "Not identified"
                )}
            </td>

            <td>
                ${formatDate(item.date)}
            </td>

            <td>
                ${item.amount
                    ? formatCurrency(item.amount)
                    : "—"}
            </td>

            <td>${reviewBadge}</td>

            <td>${ocrBadge}</td>

            ${actions ? `
                <td>
                    <div class="action-buttons">

                        <button
                            class="small-action"
                            data-action="view"
                            data-id="${item.id}">
                            Review
                        </button>

                        <button
                            class="small-action delete"
                            data-action="delete"
                            data-id="${item.id}">
                            Delete
                        </button>

                    </div>
                </td>
            ` : ""}
        </tr>
    `;
}


function renderDocuments() {
    const table = $("documentTable");

    if (!table) return;

    const search =
        ($("searchInput")?.value || "")
            .trim()
            .toLowerCase();

    const status =
        $("statusFilter")?.value || "all";

    const type =
        $("typeFilter")?.value || "all";

    const from =
        $("dateFrom")?.value || "";

    const to =
        $("dateTo")?.value || "";

    const filtered = documents.filter(item => {
        const haystack = (
            `${item.name} ${item.supplier} ${item.invoiceNumber}`
        ).toLowerCase();

        return (
            (!search || haystack.includes(search)) &&
            (status === "all" || item.status === status) &&
            (type === "all" || item.type === type) &&
            (!from || (item.date && item.date >= from)) &&
            (!to || (item.date && item.date <= to))
        );
    });

    table.innerHTML = filtered
        .map(item => documentRow(item, true))
        .join("");

    $("emptyDocuments")?.classList.toggle(
        "hidden",
        filtered.length !== 0
    );

    if ($("documentCount")) {
        $("documentCount").textContent =
            `Showing ${filtered.length} of ${documents.length} documents`;
    }

    table.querySelectorAll(
        "[data-action='view']"
    ).forEach(button => {
        button.addEventListener("click", () => {
            showDocumentDetails(
                Number(button.dataset.id)
            );
        });
    });

    table.querySelectorAll(
        "[data-action='delete']"
    ).forEach(button => {
        button.addEventListener("click", () => {
            deleteDocument(
                Number(button.dataset.id)
            );
        });
    });
}


// ======================================================
// RECENT DOCUMENTS
// ======================================================

function renderRecentDocuments() {
    if (!$("recentDocumentsBody")) return;

    $("recentDocumentsBody").innerHTML =
        [...documents]
            .slice(0, 5)
            .map(item => documentRow(item))
            .join("");
}


// ======================================================
// DOCUMENT FILTERS
// ======================================================

[
    "searchInput",
    "statusFilter",
    "typeFilter",
    "dateFrom",
    "dateTo"
].forEach(id => {
    $(id)?.addEventListener(
        id === "searchInput" ? "input" : "change",
        renderDocuments
    );
});


// ======================================================
// INVOICE REGISTER
// ======================================================

function renderInvoiceRegister() {
    const table = $("invoiceRegisterTable");

    if (!table) return;

    const registerDocuments = [...documents].sort(
        (a, b) => b.id - a.id
    );

    const grandTotal = registerDocuments.reduce(
        (sum, item) => {
            return sum + (Number(item.amount) || 0);
        },
        0
    );

    if (registerDocuments.length === 0) {
        table.innerHTML = `
            <tr>
                <td colspan="7" class="muted">
                    No documents have been uploaded yet.
                </td>
            </tr>
        `;

    } else {
        table.innerHTML = registerDocuments.map(item => {
            const ocrBadge =
                item.ocrStatus === "Completed"
                    ? badge("Completed", "processed")
                    : item.ocrStatus === "Failed"
                        ? badge("Failed", "pending")
                        : badge("Pending", "pending");

            return `
                <tr>

                    <td>
                        <div class="file-cell">

                            <span class="file-mini">
                                ${escapeHTML(
                                    item.type === "PDF"
                                        ? "PDF"
                                        : item.type === "Image"
                                            ? "IMG"
                                            : item.type
                                )}
                            </span>

                            ${escapeHTML(item.name)}

                        </div>
                    </td>

                    <td class="company-cell">
                        ${escapeHTML(
                            item.supplier || "Not identified"
                        )}
                    </td>

                    <td>
                        ${escapeHTML(
                            item.invoiceNumber || "—"
                        )}
                    </td>

                    <td>
                        ${formatDate(item.date)}
                    </td>

                    <td class="amount-cell">
                        ${formatCurrency(item.amount)}
                    </td>

                    <td>
                        ${ocrBadge}
                    </td>

                    <td>
                        <button
                            class="small-action"
                            data-register-view="${item.id}">
                            View / Review
                        </button>
                    </td>

                </tr>
            `;
        }).join("");
    }

    // Summary cards
    if ($("registerTotalDocuments")) {
        $("registerTotalDocuments").textContent =
            registerDocuments.length;
    }

    if ($("registerGrandTotal")) {
        $("registerGrandTotal").textContent =
            formatCurrency(grandTotal);
    }

    // Table footer
    if ($("invoiceRegisterTableTotal")) {
        $("invoiceRegisterTableTotal").textContent =
            formatCurrency(grandTotal);
    }

    if ($("invoiceRegisterCount")) {
        $("invoiceRegisterCount").textContent =
            `${registerDocuments.length} documents`;
    }

    // View / Review button events
    table.querySelectorAll(
        "[data-register-view]"
    ).forEach(button => {
        button.addEventListener("click", () => {
            const id = Number(
                button.dataset.registerView
            );

            showDocumentDetails(id);
        });
    });
}


// ======================================================
// STRUCTURED OCR REVIEW
// ======================================================

function readableFieldName(key) {
    return String(key)
        .replace(/_/g, " ")
        .replace(/\b\w/g, char => char.toUpperCase());
}


function renderStructuredFields(data) {
    const entries = Object.entries(data || {})
        .filter(([key]) => /^[a-zA-Z0-9_]+$/.test(key));

    if (!entries.length) {
        return `
            <p class="muted">
                No structured fields were identified.
                The original OCR text is available below.
            </p>
        `;
    }

    return `
        <div class="structured-fields">

            ${entries.map(([key, value]) => `
                <div class="field">

                    <label for="extracted_${escapeHTML(key)}">
                        ${escapeHTML(
                            readableFieldName(key)
                        )}
                    </label>

                    <input
                        id="extracted_${escapeHTML(key)}"
                        data-extracted-key="${escapeHTML(key)}"
                        value="${escapeHTML(
                            value === null || value === undefined
                                ? ""
                                : value
                        )}"
                    >

                </div>
            `).join("")}

        </div>
    `;
}


function collectStructuredFields() {
    const result = {};

    document.querySelectorAll(
        "[data-extracted-key]"
    ).forEach(input => {
        const key = input.dataset.extractedKey;

        result[key] = input.value.trim();
    });

    return result;
}


// ======================================================
// DOCUMENT DETAILS
// ======================================================

async function showDocumentDetails(id) {
    activeDocumentId = id;

    $("dialogTitle").textContent =
        "Loading document...";

    $("dialogContent").innerHTML = `
        <p class="muted">
            Loading document and OCR results...
        </p>
    `;

    $("documentDialog").showModal();

    try {
        const data = await apiRequest(
            `/api/documents/${id}`
        );

        const doc = data.document;

        const extractedData = parseExtractedData(
            doc.extracted_data
        );

        const supplier =
            doc.supplier ||
            getExtractedValue(extractedData, [
                "supplier",
                "company",
                "company_name",
                "supplier_name"
            ]);

        const invoiceNumber =
            doc.invoice_number ||
            getExtractedValue(extractedData, [
                "invoice_number",
                "reference_number",
                "reference_id",
                "invoice_no"
            ]);

        const dateValue =
            doc.invoice_date ||
            getExtractedValue(extractedData, [
                "invoice_date",
                "issue_date",
                "document_date",
                "date"
            ]);

        let amount = Number(doc.amount || 0);

        const extractedAmount = getExtractedValue(
            extractedData,
            [
                "amount",
                "total_amount",
                "invoice_amount",
                "total",
                "grand_total"
            ]
        );

        if (
            amount === 0 &&
            extractedAmount !== "" &&
            Number(extractedAmount) !== 0
        ) {
            amount = Number(extractedAmount) || 0;
        }

        $("dialogTitle").textContent =
            doc.file_name || "Document";

        const formattedDate = dateValue
            ? String(dateValue).slice(0, 10)
            : "";

        const ocrText = doc.ocr_text || "";

        const storedFilename =
            (doc.file_path || "")
                .split(/[\\/]/)
                .pop();

        const fileUrl = storedFilename
            ? `${API_URL}/api/files/${encodeURIComponent(
                storedFilename
            )}`
            : "";

        $("dialogContent").innerHTML = `

            <div class="detail-row">

                <span>OCR status</span>

                ${
                    badge(
                        doc.ocr_status || "Pending",
                        doc.ocr_status === "Completed"
                            ? "processed"
                            : "pending"
                    )
                }

            </div>

            <div class="detail-row">

                <span>Review status</span>

                ${
                    badge(
                        doc.status || "Pending",
                        doc.status === "Reviewed"
                            ? "processed"
                            : "pending"
                    )
                }

            </div>

            <div class="dialog-actions"
                style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0">

                ${fileUrl ? `

                    <a
                        class="small-action"
                        href="${fileUrl}"
                        target="_blank"
                        rel="noopener">

                        Preview / Open original file

                    </a>

                    <a
                        class="small-action"
                        href="${fileUrl}"
                        download="${escapeHTML(
                            doc.file_name || "document"
                        )}">

                        Download

                    </a>

                ` : ""}

            </div>

            <form id="reviewForm">

                <h3>Structured extracted data</h3>

                <p class="muted">
                    These fields are automatically identified by OCR.
                    Correct any values before saving.
                </p>

                <div class="field">

                    <label for="reviewSupplier">
                        Supplier / Company
                    </label>

                    <input
                        id="reviewSupplier"
                        value="${escapeHTML(supplier)}"
                    >

                </div>

                <div class="field">

                    <label for="reviewInvoiceNumber">
                        Invoice number / Reference number
                    </label>

                    <input
                        id="reviewInvoiceNumber"
                        value="${escapeHTML(invoiceNumber)}"
                    >

                </div>

                <div class="field">

                    <label for="reviewDate">
                        Invoice / Document date
                    </label>

                    <input
                        id="reviewDate"
                        type="date"
                        value="${escapeHTML(formattedDate)}"
                    >

                </div>

                <div class="field">

                    <label for="reviewAmount">
                        Amount (₹)
                    </label>

                    <input
                        id="reviewAmount"
                        type="number"
                        min="0"
                        step="0.01"
                        value="${amount.toFixed(2)}"
                        required
                    >

                </div>

                <div id="structuredFieldsContainer">

                    ${renderStructuredFields(extractedData)}

                </div>

                <div class="field">

                    <label for="ocrText">
                        Full extracted OCR text (read-only)
                    </label>

                    <textarea
                        id="ocrText"
                        rows="9"
                        readonly>${
                            escapeHTML(
                                ocrText ||
                                "No text was extracted. Try a clearer scan or image."
                            )
                        }</textarea>

                </div>

                <p
                    id="reviewMessage"
                    class="muted"
                    role="status">
                </p>

                <div class="dialog-actions"
                    style="display:flex;gap:8px;flex-wrap:wrap">

                    <button
                        type="submit"
                        class="primary-button">

                        Save corrections & mark reviewed

                    </button>

                    <button
                        type="button"
                        class="small-action"
                        id="saveOnlyButton">

                        Save corrections only

                    </button>

                </div>

            </form>
        `;

        $("reviewForm").addEventListener(
            "submit",
            event => {
                event.preventDefault();

                saveDocumentReview(id, true);
            }
        );

        $("saveOnlyButton").addEventListener(
            "click",
            () => {
                saveDocumentReview(id, false);
            }
        );

    } catch (error) {
        $("dialogContent").innerHTML = `
            <p role="alert">
                ${escapeHTML(error.message)}
            </p>
        `;
    }
}


// ======================================================
// SAVE REVIEW
// ======================================================

async function saveDocumentReview(id, markReviewed) {
    const message = $("reviewMessage");

    const extractedData = collectStructuredFields();

    extractedData.supplier =
        $("reviewSupplier").value.trim();

    extractedData.invoice_number =
        $("reviewInvoiceNumber").value.trim();

    extractedData.invoice_date =
        $("reviewDate").value;

    extractedData.amount =
        $("reviewAmount").value;

    const payload = {
        supplier: $("reviewSupplier").value.trim(),

        invoice_number:
            $("reviewInvoiceNumber").value.trim(),

        invoice_date:
            $("reviewDate").value,

        amount:
            $("reviewAmount").value,

        extracted_data: extractedData,

        mark_reviewed: markReviewed
    };

    try {
        const data = await apiRequest(
            `/api/documents/${id}`,
            {
                method: "PUT",

                headers: {
                    "Content-Type": "application/json"
                },

                body: JSON.stringify(payload)
            }
        );

        message.textContent =
            data.message || "Saved successfully.";

        await loadDocuments();

        if (markReviewed) {
            await showDocumentDetails(id);
        }

    } catch (error) {
        message.textContent = error.message;
    }
}


// ======================================================
// DELETE DOCUMENT
// ======================================================

async function deleteDocument(id) {
    const item = documents.find(
        doc => doc.id === id
    );

    if (!confirm(
        `Delete "${item?.name || "this document"}" permanently? This also deletes its stored file.`
    )) {
        return;
    }

    try {
        await apiRequest(
            `/api/documents/${id}`,
            {
                method: "DELETE"
            }
        );

        await loadDocuments();

    } catch (error) {
        alert(
            `Could not delete document: ${error.message}`
        );
    }
}


// ======================================================
// CLOSE DIALOG
// ======================================================

$("closeDialog")?.addEventListener("click", () => {
    $("documentDialog").close();
});


// ======================================================
// DASHBOARD
// ======================================================

function refreshDashboard() {
    const total = documents.length;

    const ocrDone = documents.filter(
        d => d.ocrStatus === "Completed"
    ).length;

    const reviewed = documents.filter(
        d => d.status === "Reviewed"
    ).length;

    const pending = total - reviewed;

    const amount = documents.reduce(
        (sum, d) => sum + (Number(d.amount) || 0),
        0
    );

    if ($("totalDocuments")) {
        $("totalDocuments").textContent = total;
    }

    if ($("processedDocuments")) {
        $("processedDocuments").textContent = ocrDone;
    }

    if ($("pendingDocuments")) {
        $("pendingDocuments").textContent = pending;
    }

    if ($("totalExpenses")) {
        $("totalExpenses").textContent =
            formatCurrency(amount);
    }

    renderRecentDocuments();

    renderDocuments();

    renderInvoiceRegister();

    renderReports();
}


// ======================================================
// REPORTS
// ======================================================

function renderReports() {
    const total = documents.length;

    const ocrDone = documents.filter(
        d => d.ocrStatus === "Completed"
    ).length;

    const reviewed = documents.filter(
        d => d.status === "Reviewed"
    ).length;

    const pending = total - reviewed;

    const amounts = documents.filter(
        d => d.amount > 0
    );

    const totalAmount = amounts.reduce(
        (sum, d) => sum + d.amount,
        0
    );

    const average = amounts.length
        ? totalAmount / amounts.length
        : 0;

    const highest = amounts.reduce(
        (best, d) => {
            return d.amount > best.amount
                ? d
                : best;
        },
        {
            amount: 0,
            supplier: "—"
        }
    );

    if ($("reportTotalExpenses")) {
        $("reportTotalExpenses").textContent =
            formatCurrency(totalAmount);
    }

    if ($("averageInvoice")) {
        $("averageInvoice").textContent =
            formatCurrency(average);
    }

    if ($("highestInvoice")) {
        $("highestInvoice").textContent =
            formatCurrency(highest.amount);
    }

    if ($("highestSupplier")) {
        $("highestSupplier").textContent =
            highest.supplier || "Supplier not entered";
    }

    if ($("processingRate")) {
        $("processingRate").textContent =
            `${total
                ? Math.round(ocrDone / total * 100)
                : 0}%`;
    }

    if ($("reportProcessed")) {
        $("reportProcessed").textContent = reviewed;
    }

    if ($("reportPending")) {
        $("reportPending").textContent = pending;
    }

    if ($("donutTotal")) {
        $("donutTotal").textContent = total;
    }

    const reviewedPercent =
        total
            ? reviewed / total * 100
            : 0;

    if ($("statusDonut")) {
        $("statusDonut").style.background =
            `conic-gradient(
                #168767 0 ${reviewedPercent}%,
                #f0bd60 ${reviewedPercent}% 100%
            )`;
    }


    // SUPPLIER EXPENSE REPORT

    const supplierTotals = {};

    documents.forEach(d => {
        if (d.amount > 0) {
            const name =
                d.supplier || "Unknown supplier";

            supplierTotals[name] =
                (supplierTotals[name] || 0) + d.amount;
        }
    });

    const entries = Object.entries(supplierTotals)
        .sort((a, b) => b[1] - a[1]);

    const max = Math.max(
        1,
        ...entries.map(entry => entry[1])
    );

    if ($("supplierReport")) {
        $("supplierReport").innerHTML =
            entries.length
                ? entries.map(([name, value]) => `
                    <div class="supplier-row">

                        <div class="supplier-line">

                            <span>
                                ${escapeHTML(name)}
                            </span>

                            <strong>
                                ${formatCurrency(value)}
                            </strong>

                        </div>

                        <div class="progress-track">

                            <div
                                class="progress-fill"
                                style="width:${value / max * 100}%">
                            </div>

                        </div>

                    </div>
                `).join("")

                : `
                    <p class="muted">
                        No recorded expenses yet.
                    </p>
                `;
    }


    // MONTHLY EXPENSE CHART

    if ($("monthlyChart")) {
        const now = new Date();

        const months = [];

        for (let offset = 5; offset >= 0; offset--) {
            const d = new Date(
                now.getFullYear(),
                now.getMonth() - offset,
                1
            );

            const key =
                `${d.getFullYear()}-${String(
                    d.getMonth() + 1
                ).padStart(2, "0")}`;

            months.push({
                key,

                label: d.toLocaleDateString(
                    "en-IN",
                    {
                        month: "short"
                    }
                ),

                amount: 0
            });
        }

        documents.forEach(doc => {
            if (!doc.date || !doc.amount) return;

            const key = doc.date.slice(0, 7);

            const month = months.find(
                m => m.key === key
            );

            if (month) {
                month.amount += doc.amount;
            }
        });

        const maxMonth = Math.max(
            1,
            ...months.map(m => m.amount)
        );

        $("monthlyChart").innerHTML =
            months.map(m => `
                <div
                    class="month-column"
                    title="${escapeHTML(
                        formatCurrency(m.amount)
                    )}">

                    <div
                        class="month-bar"
                        style="height:${Math.max(
                            m.amount ? 5 : 0,
                            m.amount / maxMonth * 100
                        )}%">
                    </div>

                    <span>
                        ${escapeHTML(m.label)}
                    </span>

                    <small>
                        ${escapeHTML(
                            formatCurrency(m.amount)
                        )}
                    </small>

                </div>
            `).join("");
    }
}


// ======================================================
// FILE UPLOAD
// ======================================================

const fileInput = $("fileInput");

const uploadBox = $("uploadBox");

const selectedFilePanel = $("selectedFile");

const addDocumentButton = $("addDocumentButton");

const uploadMessage = $("uploadMessage");


function formatFileSize(bytes) {
    return bytes < 1024 * 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${(bytes / 1048576).toFixed(2)} MB`;
}


function clearSelectedFile() {
    selectedFile = null;

    fileInput.value = "";

    selectedFilePanel.classList.add("hidden");

    addDocumentButton.disabled = true;
}


function validateAndSelectFile(file) {
    if (!file) return;

    const allowed = [
        "application/pdf",
        "image/jpeg",
        "image/png"
    ];

    if (!allowed.includes(file.type)) {
        clearSelectedFile();

        uploadMessage.textContent =
            "Choose a PDF, JPG or PNG file.";

        return;
    }

    if (file.size > 10 * 1024 * 1024) {
        clearSelectedFile();

        uploadMessage.textContent =
            "File must be 10 MB or smaller.";

        return;
    }

    selectedFile = file;

    $("selectedFileName").textContent =
        file.name;

    $("selectedFileSize").textContent =
        formatFileSize(file.size);

    $("selectedFileIcon").textContent =
        file.type === "application/pdf"
            ? "PDF"
            : "IMG";

    selectedFilePanel.classList.remove("hidden");

    addDocumentButton.disabled = false;

    uploadMessage.textContent =
        "File selected and ready to upload.";
}


// Browse button
$("browseButton").addEventListener(
    "click",
    event => {
        event.stopPropagation();

        fileInput.click();
    }
);


// Upload box click
uploadBox.addEventListener(
    "click",
    event => {
        if (
            event.target === uploadBox ||
            event.target.classList.contains("upload-symbol") ||
            event.target.tagName === "H2" ||
            event.target.tagName === "P"
        ) {
            fileInput.click();
        }
    }
);


// Keyboard support
uploadBox.addEventListener(
    "keydown",
    event => {
        if (
            event.key === "Enter" ||
            event.key === " "
        ) {
            event.preventDefault();

            fileInput.click();
        }
    }
);


// File selection
fileInput.addEventListener(
    "change",
    () => {
        validateAndSelectFile(
            fileInput.files[0]
        );
    }
);


// Remove selected file
$("removeSelectedFile").addEventListener(
    "click",
    clearSelectedFile
);


// Drag and drop
["dragenter", "dragover"].forEach(name => {
    uploadBox.addEventListener(
        name,
        event => {
            event.preventDefault();

            uploadBox.classList.add("drag-over");
        }
    );
});


["dragleave", "drop"].forEach(name => {
    uploadBox.addEventListener(
        name,
        event => {
            event.preventDefault();

            uploadBox.classList.remove("drag-over");
        }
    );
});


uploadBox.addEventListener(
    "drop",
    event => {
        validateAndSelectFile(
            event.dataTransfer.files[0]
        );
    }
);


// ======================================================
// UPLOAD TO BACKEND
// ======================================================

addDocumentButton.addEventListener(
    "click",
    async () => {
        if (!selectedFile) return;

        const form = new FormData();

        form.append("file", selectedFile);

        form.append(
            "supplier",
            $("supplierInput").value.trim()
        );

        form.append(
            "invoiceDate",
            $("invoiceDate").value
        );

        form.append(
            "amount",
            $("invoiceAmount").value || "0"
        );

        addDocumentButton.disabled = true;

        uploadMessage.textContent =
            "Uploading file and running OCR. Please wait...";

        try {
            const data = await apiRequest(
                "/api/documents",
                {
                    method: "POST",
                    body: form
                }
            );

            uploadMessage.textContent =
                data.message || "Upload complete.";

            $("supplierInput").value = "";

            $("invoiceDate").value = "";

            $("invoiceAmount").value = "";

            clearSelectedFile();

            await loadDocuments();

            showPage("documents");

        } catch (error) {
            uploadMessage.textContent =
                error.message;

            addDocumentButton.disabled =
                !selectedFile;
        }
    }
);


// ======================================================
// SETTINGS
// ======================================================

const settingFieldIds = [
    "userName",
    "userEmail",
    "companyName",
    "userPhone",
    "processingNotification",
    "pendingNotification",
    "defaultFormat"
];


function updateProfileDisplay() {
    const name =
        $("userName").value.trim() || "User";

    $("topUserName").textContent = name;

    $("topAvatar").textContent =
        name.charAt(0).toUpperCase();
}


function loadSettings() {
    try {
        const saved = JSON.parse(
            localStorage.getItem(SETTINGS_KEY) || "{}"
        );

        settingFieldIds.forEach(id => {
            const el = $(id);

            if (!(id in saved)) return;

            if (el.type === "checkbox") {
                el.checked = Boolean(saved[id]);

            } else {
                el.value = saved[id];
            }
        });

        updateProfileDisplay();

    } catch (error) {
        console.warn(
            "Settings could not be loaded:",
            error
        );
    }
}


// Save settings
$("saveSettings").addEventListener(
    "click",
    () => {
        const settings = {};

        settingFieldIds.forEach(id => {
            const el = $(id);

            settings[id] =
                el.type === "checkbox"
                    ? el.checked
                    : el.value.trim();
        });

        if (
            settings.userEmail &&
            !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
                settings.userEmail
            )
        ) {
            $("settingsMessage").textContent =
                "Please enter a valid email address.";

            return;
        }

        localStorage.setItem(
            SETTINGS_KEY,
            JSON.stringify(settings)
        );

        updateProfileDisplay();

        $("settingsMessage").textContent =
            "Settings saved in this browser.";
    }
);


// ======================================================
// APPLICATION START
// ======================================================

loadSettings();

testBackend();

loadDocuments();