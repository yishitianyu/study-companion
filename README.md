# AI Study Companion

A full-stack AI-driven learning assistant prototype for a course project.

## Run

```powershell
cd "C:\Users\35188\Documents\New project"
$env:MSSQL_AUTHENTICATION="windows"
$env:MSSQL_SERVER="localhost\SQLEXPRESS"
$env:MSSQL_DATABASE="ai_study_companion"
node server.js
```

Open `http://localhost:3000`.

The server creates the database and tables on startup, then seeds them from `data/data.json` if the database is empty.

## Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Admin | `admin@study.local` | `admin123` |
| Teacher | `teacher@study.local` | `teacher123` |
| Student | `student@study.local` | `student123` |

## Implemented requirements

| Area | Status |
| --- | --- |
| JWT login/register | Implemented with HMAC-SHA256 demo JWT tokens. |
| Role permissions | Implemented. User management is admin-only. |
| User management | Implemented for admin users. |
| Core business modules | Implemented: courses, resources, notes, flashcards, quizzes, study sessions. |
| CRUD + REST API | Implemented for users, courses, resources, notes, flashcards, quizzes, and study sessions. |
| Database relationships | Modeled through IDs such as `courseId`, `ownerId`, `sourceNoteId`, and `userId` in `data/data.json`. |
| Protected frontend routes | Implemented in the SPA tab router. The app requires login; admin page requires admin role. |
| Page interaction and validation | Implemented with native HTML form validation and API error handling. |
| AI plugin | Implemented as `StudyMaterialPlugin` flow in the backend. It can call an external AI endpoint or use a local fallback. |
| Dashboard charts and analytics | Implemented with dashboard statistic cards and a Canvas chart. |

## Technology note

The original team split mentions React, EF Core, and Semantic Kernel. This prototype currently uses dependency-free Node.js, HTML, CSS, and JavaScript for the frontend, and SQL Server for persistence.

That means:

- React is represented by a vanilla JavaScript SPA.
- EF Core is represented by SQL Server tables with explicit relationship IDs.
- Semantic Kernel is represented by a backend AI plugin abstraction and optional external LLM endpoint.

If you use SQL Login instead of Windows Authentication, set `MSSQL_AUTHENTICATION` to `default` or leave it unset, then provide `MSSQL_USER` and `MSSQL_PASSWORD`.

For a strict .NET + React submission, this project should be migrated to ASP.NET Core, EF Core, React, and Semantic Kernel while preserving the same entities and user flows.

## Optional AI integration

By default, the app uses a deterministic local generator so the demo works without any external service.

To connect a real AI service, set:

```powershell
$env:OPENAI_API_KEY="your-key"
$env:AI_API_URL="your-ai-endpoint"
node server.js
```

The endpoint should accept JSON containing `plugin`, `note`, and `instruction`, then return:

```json
{
  "summary": "Short study summary",
  "flashcards": [{ "front": "Question", "back": "Answer" }],
  "quiz": {
    "title": "Quiz title",
    "questions": [
      {
        "prompt": "Question",
        "options": ["A", "B", "C", "D"],
        "answer": "A"
      }
    ]
  }
}
```
