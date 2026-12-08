"""Draws docs/architecture.png. Run: python docs/make_diagram.py (needs matplotlib)."""
from pathlib import Path

import matplotlib.pyplot as plt
from matplotlib.patches import FancyArrowPatch, FancyBboxPatch, Rectangle

OUT = Path(__file__).resolve().parent / "architecture.png"
LEGACY, NEW, OUTSIDE, STORE, PEOPLE, LOCALAI = "#e8e8e8", "#dbeafe", "#fde7c8", "#e3f4e1", "#f3e8ff", "#d9f2ef"


def box(ax, x, y, w, h, title, lines=(), color=NEW):
    ax.add_patch(FancyBboxPatch((x, y), w, h, boxstyle="round,pad=0.02,rounding_size=0.12", fc=color, ec="#44505f", lw=1.2))
    ax.text(x + w / 2, y + h - 0.18, title, ha="center", va="top", fontsize=9.3, weight="bold")
    for i, line in enumerate(lines):
        ax.text(x + w / 2, y + h - 0.48 - i * 0.24, line, ha="center", va="top", fontsize=7.2)


def arrow(ax, a, b, text="", color="#44505f", dy=0.12, style="-|>"):
    ax.add_patch(FancyArrowPatch(a, b, arrowstyle=style, mutation_scale=12, lw=1.3, color=color))
    if text:
        ax.text((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + dy, text, ha="center", fontsize=6.9, color=color)


def main() -> None:
    fig, ax = plt.subplots(figsize=(17, 10))
    ax.set_xlim(0, 17)
    ax.set_ylim(0, 10.2)
    ax.axis("off")
    ax.text(8.5, 10.05, "Freight hold assistant: sources, privacy boundary, what the models receive, and what is new",
            ha="center", va="top", fontsize=13, weight="bold")

    # Legacy sources (read only)
    box(ax, 0.2, 7.0, 3.0, 2.3, "Legacy job system (read only)", ["exports: job list, containers,", "charges, SE16 tables, tracker,",
                                                                  "REF tariffs; screens for staff", "(no database access)"], LEGACY)
    box(ax, 0.2, 4.6, 3.0, 2.1, "Mailbox and document store", ["575 emails (.eml)", "474 PDFs: text + scans,", "bundles, ID card copies"], LEGACY)
    box(ax, 0.2, 2.4, 3.0, 1.9, "Company files", ["procedures + register", "(current / superseded)", "180 closed cases"], LEGACY)
    box(ax, 0.2, 0.3, 3.0, 1.8, "Customers on Telegram", ["simulator or own bot", "(overseas service)"], OUTSIDE)

    # Privacy boundary: everything inside stays on this computer
    ax.add_patch(Rectangle((3.55, 0.15), 9.25, 9.25, fill=False, ls="--", lw=1.6, ec="#b42318"))
    ax.text(8.17, 9.5, "PRIVACY BOUNDARY: runs on the company's computer; raw personal data never leaves it",
            ha="center", fontsize=8.6, color="#b42318", weight="bold")

    box(ax, 3.8, 6.6, 3.0, 2.5, "Ingest (new, code)", ["clean messy exports", "classify 575 emails (rules)", "pdf.js text + local OCR",
                                                       "(rotation, enhancement)", "split bundles, link by job,", "B/L, container, voyage"])
    box(ax, 3.8, 3.7, 3.0, 2.6, "Privacy gateway (new)", ["party master + people directory", "IC / phone / email / names", "-> tokens [CUSTOMER_P1011]",
                                                          "OCR: confident words only", "images: never sent; previews", "redacted, ID cards blacked out"])
    box(ax, 3.8, 0.4, 3.0, 2.9, "Telegram intake + outbox (new)", ["store updates, then confirm them", "queue, 2 workers, 3 tries", "linked chat + owner check",
                                                                   "send only after approval,", "one outbox row per ticket"])
    box(ax, 7.1, 6.6, 2.7, 2.5, "App database (SQLite)", ["masked records, events,", "documents, mismatches,", "tickets, drafts, decisions,", "append-only audit log"], STORE)
    box(ax, 7.1, 4.6, 2.7, 1.7, "Vault (encrypted)", ["token -> real value", "AES-256-GCM, VAULT_KEY", "staff re-identification only"], STORE)
    box(ax, 7.1, 2.3, 2.7, 2.0, "Evidence engine (code)", ["cause, timeline, evidence", "D&D: TAR-01 tiers,", "POL-01 split by cause/party", "mismatches (SOP-IMP-07)"])
    box(ax, 7.1, 0.4, 2.7, 1.6, "Search index (masked)", ["FTS5 keywords + bge-m3", "embeddings, current", "procedures only"], STORE)
    box(ax, 10.1, 6.6, 2.5, 2.5, "Local models (Ollama)", ["qwen3.5:4b: reads the", "masked customer message", "(intent, flags only)", "bge-m3: embeddings"], LOCALAI)
    box(ax, 10.1, 2.3, 2.5, 4.0, "Staff app (Nuxt 4, new)", ["sign-in, roles on server", "ops: tickets, approve/edit/", "reject, lookup, chatbot", "supervisor: all, overdue,",
                                                            "reassign, stats", "admin: users, chat links,", "procedures (no approving)", "pending-draft badge"])
    box(ax, 10.1, 0.4, 2.5, 1.6, "Reminder emails", ["one per ticket after", "REVIEW_REMINDER_MINUTES", "no customer data"], NEW)

    # Outside the boundary
    box(ax, 13.3, 6.4, 3.4, 2.9, "Cloud model (gpt-6-luna)", ["receives ONLY masked packs:", "job ref, cause, dates, D&D,", "procedure lines, E/D/P ids",
                                                             "returns JSON draft / answer", "-> checked by code before", "a person sees it"], OUTSIDE)
    box(ax, 13.3, 3.4, 3.4, 2.5, "Staff (people)", ["operations executives", "supervisors", "administrators", "decide; nothing is sent", "without their approval"], PEOPLE)
    box(ax, 13.3, 0.4, 3.4, 2.4, "SMTP test mailbox", ["reviewer + supervisor", "get a link to the ticket"], OUTSIDE)

    arrow(ax, (3.2, 8.1), (3.8, 7.9), "read")
    arrow(ax, (3.2, 5.6), (3.8, 7.0), "read")
    arrow(ax, (3.2, 3.3), (3.8, 4.4), "read")
    arrow(ax, (5.3, 6.6), (5.3, 6.3), "")
    arrow(ax, (6.8, 5.2), (7.1, 7.3), "masked", dy=0.0)
    arrow(ax, (6.8, 4.6), (7.1, 5.3), "values")
    arrow(ax, (3.2, 1.2), (3.8, 1.5), "messages", dy=0.15, style="<|-|>")
    arrow(ax, (6.8, 2.2), (10.1, 7.2), "masked message", color="#0f766e", dy=0.25)
    arrow(ax, (8.45, 6.6), (8.45, 4.3), "")
    arrow(ax, (9.8, 3.3), (10.1, 3.5), "")
    arrow(ax, (12.6, 6.0), (13.3, 7.3), "masked pack only", color="#b42318", dy=0.25)
    arrow(ax, (13.3, 6.7), (12.6, 5.5), "JSON, checked", color="#b42318", dy=-0.35)
    arrow(ax, (12.6, 4.4), (13.3, 4.6), "approve / edit", style="<|-|>")
    arrow(ax, (12.6, 1.2), (13.3, 1.4), "reminder")
    arrow(ax, (9.8, 1.2), (10.1, 2.7), "citations")
    ax.text(0.2, 0.05, "Grey: legacy (unchanged)   Blue: new   Green: stores   Teal: local AI   Orange: outside the company   Purple: people",
            fontsize=7.5, color="#44505f")
    fig.savefig(OUT, dpi=110, bbox_inches="tight")


if __name__ == "__main__":
    main()
