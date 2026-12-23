# MEETMIND AI — IGNITE 2026 Project

**MEETMIND AI** is an AI-powered meeting summarization, speaker identification, and smart task management web application built with React, TypeScript, Tailwind CSS, Express, and the Google Gemini API.

It turns meeting audio recordings or pasted transcripts (English, Telugu, or mixed Telugu–English) into concise five-line summaries, key decisions, announcements, follow-up requirements, and evidence-backed action items—without inventing owners, speakers, or deadlines.

---

## Core Features

1. **Dashboard**: Overview of total meetings, tasks identified, pending tasks, completed tasks, overdue tasks, upcoming deadlines, overall completion progress bar, recent meetings, and quick **Create New Meeting** / **Try Sample Demo** actions.
2. **New Meeting & Transcription**:
   - Upload audio recordings (`MP3`, `WAV`, `M4A`, `WebM`, `OGG`, `AAC`, `FLAC`, up to 20 MB) with required participant consent before processing.
   - Server-side transcription powered by `gemini-3.5-transcribe` (`v1beta`), with automatic fallback prompt to paste a transcript manually if transcription fails.
   - Paste existing transcripts in **English**, **Telugu**, or **Mixed Telugu and English**, or load the prebuilt IGNITE 2026 sample transcript.
   - Mandatory **Review, Edit & Confirm Transcript** gate before generating the final summary.
   - Duplicate-submission locks and explicit **Retry** controls for failed requests.
3. **Speaker Identification**:
   - Detects speaker labels (`Speaker 1`, `Speaker 2`, `Speaker 3`, or named labels) and marks uncertain speakers clearly as **Speaker not identified / Unidentified**.
   - Manual speaker renaming that propagates to the transcript and linked task owners.
4. **AI Meeting Intelligence**:
   - Structured JSON generation via `gemini-helium` producing a **five-line meeting summary**, **discussion points**, **final decisions**, **announcements**, and **follow-up requirements**.
   - Every section and meeting metadata field (title, date, language) is editable inline.
5. **Smart Task Extraction**:
   - Extracts task description, owner, deadline, priority, exact verbatim supporting sentence, and confirmation status (`Needs confirmation`, `Confirmed`, `Rejected`).
   - Displays `Not assigned` or `Not specified` when details are missing—never guesses.
   - Unicode-aware duplicate and similar task detection across meetings.
6. **Advanced Task Manager**:
   - Searchable table (desktop) and stacked cards (mobile) with completion progress indicator.
   - Add manual tasks, edit, assign owners, set deadlines, delete with inline confirmation, and update status (`Pending`, `In Progress`, `Completed`).
   - Filters for status (including `Needs confirmation` and `Overdue`), owner, and deadline.
7. **Meeting History & Backups**:
   - Search by title/keyword and filter by date range (`From` / `To`).
   - Reopen, edit, or delete saved meetings.
   - Export and import validated **JSON backups** (merge or replace mode).
8. **Exports**:
   - **TXT** (UTF-8 with BOM, preserves Telugu and English).
   - **PDF** (vector text for English; high-DPI browser canvas shaping for Telugu/Unicode transcripts).
   - **CSV** (UTF-8 with BOM and spreadsheet formula-injection protection).
   - **JSON** (full portable backup).
9. **Privacy & Security**:
   - Participant permission consent gate before audio upload.
   - No automatic microphone recording.
   - Temporary audio stays strictly in server memory and is wiped immediately after processing (with verified deletion confirmations logged).
   - Server-side `GEMINI_API_KEY` handling with `store: false` on Gemini calls.
   - Clear disclosure that browser `localStorage` data is local-only and **not cloud-synchronized**.

---

## Project Structure

```
├── server.ts                  # Express backend (/api/transcribe, /api/analyze) + Vite middleware
├── index.html                 # HTML entry & Google Fonts (Plus Jakarta Sans, DM Sans, JetBrains Mono, Noto Sans Telugu)
├── package.json               # Scripts & dependencies
├── .env.example               # Environment variable template (no secrets)
├── src/
│   ├── App.tsx                # Root workspace layout, routing state, localStorage sync
│   ├── types.ts               # Shared TypeScript interfaces
│   ├── index.css              # Tailwind CSS v4 tokens & white/light-purple theme
│   ├── lib/
│   │   ├── sampleData.ts      # IGNITE 2026 sample demo transcript & initial demo record
│   │   ├── speakers.ts        # Speaker label detection, renaming, date/overdue helpers
│   │   ├── duplicates.ts      # Exact/similar task detection
│   │   ├── backup.ts          # JSON backup builder & strict import validator/sanitizer
│   │   ├── exportUtils.ts     # TXT, PDF (English + Unicode/Telugu), CSV, JSON exports
│   │   └── storage.ts         # Browser localStorage persistence layer
│   └── components/
│       ├── Sidebar.tsx
│       ├── ToastBar.tsx
│       ├── DashboardView.tsx
│       ├── NewMeetingView.tsx
│       ├── MeetingHistoryView.tsx
│       ├── MeetingSummaryView.tsx
│       ├── TaskManagerView.tsx
│       └── PrivacySettingsView.tsx
└── tests/
    └── meetmind.test.ts       # Functional unit tests (Node built-in test runner)
```

---

## Setup & Running Locally

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Configure environment variables**:
   Copy `.env.example` to `.env` and add your Gemini API key:
   ```env
   GEMINI_API_KEY="YOUR_GEMINI_API_KEY"
   ```
   *(In AI Studio, configure `GEMINI_API_KEY` via **Settings > Secrets**—do not hardcode it in source files.)*

3. **Start the development server** (runs Express API + Vite frontend on port `3000`):
   ```bash
   npm run dev
   ```

4. **Run tests**:
   ```bash
   npm test
   ```

5. **Type-check and build for production**:
   ```bash
   npm run lint
   npm run build
   ```

---

## Known Limitations

- **Local-only storage**: Meetings, tasks, and preferences are stored in browser `localStorage` for demonstration purposes. Data is not cloud-synchronized across browsers or devices; use **Export JSON Backup** in Meeting History or Privacy Settings to preserve or transfer records.
- **PDF Telugu rendering**: Non-Latin scripts (such as Telugu) are exported to PDF via browser canvas rendering to preserve glyph shaping. Output clarity depends on the device having Telugu fonts available (loaded via Google Fonts when online, or OS fallback fonts like *Nirmala UI* / *Noto Sans Telugu* when offline), and canvas-rendered PDF pages are image-based rather than selectable text.
- **Speaker diarization accuracy**: Text-only transcripts without speaker labels cannot be reliably separated automatically and are marked `Speaker not identified`. Audio speaker separation depends on recording clarity and model output.
- **Audio size limit**: Uploaded recordings are limited to **20 MB** and kept strictly in memory during processing.
