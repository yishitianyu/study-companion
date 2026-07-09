const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const useWindowsAuth = process.env.MSSQL_AUTHENTICATION === "windows";
const sql = useWindowsAuth ? require("mssql/msnodesqlv8") : require("mssql");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const DATA_FILE = path.join(ROOT, "data", "data.json");
const PUBLIC_DIR = path.join(ROOT, "public");
const JWT_SECRET = process.env.JWT_SECRET || "dev-study-companion-secret";
const AI_PROVIDER = (process.env.AI_PROVIDER || (process.env.GEMINI_API_KEY ? "gemini" : "openai")).toLowerCase();
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-4o-mini";
const OPENAI_BASE_URL = process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3-flash-preview";
const GEMINI_BASE_URL = process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta";
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const DB_NAME = process.env.MSSQL_DATABASE || "ai_study_companion";
const DB_SERVER = process.env.MSSQL_SERVER || "localhost\\SQLEXPRESS";
const DB_USER = process.env.MSSQL_USER || "";
const DB_PASSWORD = process.env.MSSQL_PASSWORD || "";
const DB_PORT = process.env.MSSQL_PORT ? Number(process.env.MSSQL_PORT) : undefined;
const DB_ENCRYPT = process.env.MSSQL_ENCRYPT === "true";
const DB_TRUST_SERVER_CERTIFICATE = process.env.MSSQL_TRUST_SERVER_CERTIFICATE !== "false";
const DB_DOMAIN = process.env.MSSQL_DOMAIN || "";
const WINDOWS_ODBC_DRIVERS = (process.env.MSSQL_ODBC_DRIVERS || "ODBC Driver 18 for SQL Server;ODBC Driver 17 for SQL Server;SQL Server Native Client 11.0")
  .split(";")
  .map((item) => item.trim())
  .filter(Boolean);
const TABLES = {
  users: "dbo.users",
  courses: "dbo.courses",
  resources: "dbo.resources",
  notes: "dbo.notes",
  flashcards: "dbo.flashcards",
  quizzes: "dbo.quizzes",
  studySessions: "dbo.study_sessions"
};
let pool = null;

function createDbConfig(database) {
  if (useWindowsAuth) {
    return {
      driver: "msnodesqlv8",
      connectionString: buildWindowsConnectionString(database, WINDOWS_ODBC_DRIVERS[0]),
      pool: {
        max: 10,
        min: 0,
        idleTimeoutMillis: 30000
      },
      connectionTimeout: 30000,
      requestTimeout: 30000
    };
  }

  const config = {
    server: DB_SERVER,
    database,
    options: {
      encrypt: DB_ENCRYPT,
      trustServerCertificate: DB_TRUST_SERVER_CERTIFICATE,
      enableArithAbort: true
    },
    pool: {
      max: 10,
      min: 0,
      idleTimeoutMillis: 30000
    },
    connectionTimeout: 30000,
    requestTimeout: 30000
  };

  if (DB_PORT) config.port = DB_PORT;
  if (useWindowsAuth) {
    config.driver = "msnodesqlv8";
    config.options.trustedConnection = true;
    delete config.user;
    delete config.password;
  } else if (process.env.MSSQL_AUTHENTICATION === "ntlm") {
    config.authentication = {
      type: "ntlm",
      options: {
        domain: DB_DOMAIN,
        userName: DB_USER,
        password: DB_PASSWORD
      }
    };
  } else {
    config.user = DB_USER;
    config.password = DB_PASSWORD;
  }

  return config;
}

function buildWindowsConnectionString(database, driverName) {
  return [
    `Driver={${driverName}}`,
    `Server=${DB_SERVER}`,
    `Database=${database}`,
    "Trusted_Connection=Yes",
    "Encrypt=No",
    "TrustServerCertificate=Yes"
  ].join(";");
}

async function connectPool(database) {
  if (!useWindowsAuth) {
    const connection = new sql.ConnectionPool(createDbConfig(database));
    await connection.connect();
    return connection;
  }

  let lastError = null;
  for (const driverName of WINDOWS_ODBC_DRIVERS) {
    const connection = new sql.ConnectionPool({
      ...createDbConfig(database),
      connectionString: buildWindowsConnectionString(database, driverName)
    });

    try {
      await connection.connect();
      console.log(`Connected to SQL Server using ${driverName}.`);
      return connection;
    } catch (error) {
      lastError = error;
      await connection.close().catch(() => {});
    }
  }

  throw lastError || new Error("Unable to connect to SQL Server with Windows Authentication.");
}

function toDate(value) {
  if (!value) return new Date();
  return value instanceof Date ? value : new Date(value);
}

function bindInputs(request, row, schema) {
  for (const [name, spec] of Object.entries(schema)) {
    const [type, transform] = Array.isArray(spec) ? spec : [spec, null];
    const value = transform ? transform(row[name]) : row[name];
    request.input(name, type, value ?? null);
  }
}

const TABLE_SCHEMAS = {
  users: {
    query: `INSERT INTO dbo.users (id, name, email, role, password_hash, created_at)
            VALUES (@id, @name, @email, @role, @passwordHash, @createdAt)`,
    schema: {
      id: sql.NVarChar(50),
      name: sql.NVarChar(100),
      email: sql.NVarChar(255),
      role: sql.NVarChar(20),
      passwordHash: sql.NVarChar(255),
      createdAt: [sql.DateTime2, toDate]
    }
  },
  courses: {
    query: `INSERT INTO dbo.courses (id, title, description)
            VALUES (@id, @title, @description)`,
    schema: {
      id: sql.NVarChar(50),
      title: sql.NVarChar(200),
      description: sql.NVarChar(sql.MAX)
    }
  },
  resources: {
    query: `INSERT INTO dbo.resources (id, course_id, title, type, content, created_at)
            VALUES (@id, @courseId, @title, @type, @content, @createdAt)`,
    schema: {
      id: sql.NVarChar(50),
      courseId: sql.NVarChar(50),
      title: sql.NVarChar(200),
      type: sql.NVarChar(50),
      content: sql.NVarChar(sql.MAX),
      createdAt: [sql.DateTime2, toDate]
    }
  },
  notes: {
    query: `INSERT INTO dbo.notes (id, course_id, resource_id, title, body, owner_id, created_at)
            VALUES (@id, @courseId, @resourceId, @title, @body, @ownerId, @createdAt)`,
    schema: {
      id: sql.NVarChar(50),
      courseId: sql.NVarChar(50),
      resourceId: sql.NVarChar(50),
      title: sql.NVarChar(200),
      body: sql.NVarChar(sql.MAX),
      ownerId: sql.NVarChar(50),
      createdAt: [sql.DateTime2, toDate]
    }
  },
  flashcards: {
    query: `INSERT INTO dbo.flashcards (id, course_id, front, back, source_note_id, created_at)
            VALUES (@id, @courseId, @front, @back, @sourceNoteId, @createdAt)`,
    schema: {
      id: sql.NVarChar(50),
      courseId: sql.NVarChar(50),
      front: sql.NVarChar(sql.MAX),
      back: sql.NVarChar(sql.MAX),
      sourceNoteId: sql.NVarChar(50),
      createdAt: [sql.DateTime2, toDate]
    }
  },
  quizzes: {
    query: `INSERT INTO dbo.quizzes (id, course_id, title, questions, source_note_id, created_at)
            VALUES (@id, @courseId, @title, @questions, @sourceNoteId, @createdAt)`,
    schema: {
      id: sql.NVarChar(50),
      courseId: sql.NVarChar(50),
      title: sql.NVarChar(200),
      questions: [sql.NVarChar(sql.MAX), (value) => JSON.stringify(value || [])],
      sourceNoteId: sql.NVarChar(50),
      createdAt: [sql.DateTime2, toDate]
    }
  },
  studySessions: {
    query: `INSERT INTO dbo.study_sessions (id, course_id, user_id, minutes, focus, created_at)
            VALUES (@id, @courseId, @userId, @minutes, @focus, @createdAt)`,
    schema: {
      id: sql.NVarChar(50),
      courseId: sql.NVarChar(50),
      userId: sql.NVarChar(50),
      minutes: sql.Int,
      focus: sql.NVarChar(200),
      createdAt: [sql.DateTime2, toDate]
    }
  }
};

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

const COLLECTIONS = {
  users: { prefix: "user", adminOnly: true },
  courses: { prefix: "course" },
  resources: { prefix: "res" },
  notes: { prefix: "note" },
  flashcards: { prefix: "card" },
  quizzes: { prefix: "quiz" },
  studySessions: { prefix: "session" }
};

async function ensureDatabase() {
  const safeDbName = DB_NAME.replace(/]/g, "]]");
  const masterPool = await connectPool("master");
  try {
    await masterPool.request().query(`
      IF DB_ID(N'${safeDbName}') IS NULL
      BEGIN
        EXEC(N'CREATE DATABASE [${safeDbName}]');
      END
    `);
  } finally {
    await masterPool.close();
  }
}

async function initializeDatabase() {
  await ensureDatabase();
  pool = await connectPool(DB_NAME);

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.users', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.users (
        id NVARCHAR(50) NOT NULL PRIMARY KEY,
        name NVARCHAR(100) NOT NULL,
        email NVARCHAR(255) NOT NULL UNIQUE,
        role NVARCHAR(20) NOT NULL CONSTRAINT DF_users_role DEFAULT ('student'),
        CONSTRAINT CK_users_role CHECK (role IN ('admin', 'teacher', 'student')),
        password_hash NVARCHAR(255) NOT NULL,
        created_at DATETIME2 NOT NULL CONSTRAINT DF_users_created_at DEFAULT (SYSUTCDATETIME())
      );
    END;
  `);

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.courses', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.courses (
        id NVARCHAR(50) NOT NULL PRIMARY KEY,
        title NVARCHAR(200) NOT NULL,
        description NVARCHAR(MAX) NOT NULL
      );
    END;
  `);

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.resources', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.resources (
        id NVARCHAR(50) NOT NULL PRIMARY KEY,
        course_id NVARCHAR(50) NOT NULL,
        title NVARCHAR(200) NOT NULL,
        type NVARCHAR(50) NOT NULL,
        content NVARCHAR(MAX) NOT NULL,
        created_at DATETIME2 NOT NULL CONSTRAINT DF_resources_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_resources_course FOREIGN KEY (course_id) REFERENCES dbo.courses(id) ON DELETE CASCADE
      );
    END;
  `);

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.notes', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.notes (
        id NVARCHAR(50) NOT NULL PRIMARY KEY,
        course_id NVARCHAR(50) NOT NULL,
        resource_id NVARCHAR(50) NULL,
        title NVARCHAR(200) NOT NULL,
        body NVARCHAR(MAX) NOT NULL,
        owner_id NVARCHAR(50) NOT NULL,
        created_at DATETIME2 NOT NULL CONSTRAINT DF_notes_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_notes_course FOREIGN KEY (course_id) REFERENCES dbo.courses(id) ON DELETE CASCADE,
        CONSTRAINT FK_notes_resource FOREIGN KEY (resource_id) REFERENCES dbo.resources(id),
        CONSTRAINT FK_notes_owner FOREIGN KEY (owner_id) REFERENCES dbo.users(id) ON DELETE CASCADE
      );
    END;
  `);

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.flashcards', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.flashcards (
        id NVARCHAR(50) NOT NULL PRIMARY KEY,
        course_id NVARCHAR(50) NOT NULL,
        front NVARCHAR(MAX) NOT NULL,
        back NVARCHAR(MAX) NOT NULL,
        source_note_id NVARCHAR(50) NULL,
        created_at DATETIME2 NOT NULL CONSTRAINT DF_flashcards_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_flashcards_course FOREIGN KEY (course_id) REFERENCES dbo.courses(id) ON DELETE CASCADE,
        CONSTRAINT FK_flashcards_note FOREIGN KEY (source_note_id) REFERENCES dbo.notes(id)
      );
    END;
  `);

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.quizzes', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.quizzes (
        id NVARCHAR(50) NOT NULL PRIMARY KEY,
        course_id NVARCHAR(50) NOT NULL,
        title NVARCHAR(200) NOT NULL,
        questions NVARCHAR(MAX) NOT NULL,
        source_note_id NVARCHAR(50) NULL,
        created_at DATETIME2 NOT NULL CONSTRAINT DF_quizzes_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_quizzes_course FOREIGN KEY (course_id) REFERENCES dbo.courses(id) ON DELETE CASCADE,
        CONSTRAINT FK_quizzes_note FOREIGN KEY (source_note_id) REFERENCES dbo.notes(id)
      );
    END;
  `);

  await pool.request().query(`
    IF OBJECT_ID(N'dbo.study_sessions', N'U') IS NULL
    BEGIN
      CREATE TABLE dbo.study_sessions (
        id NVARCHAR(50) NOT NULL PRIMARY KEY,
        course_id NVARCHAR(50) NOT NULL,
        user_id NVARCHAR(50) NULL,
        minutes INT NOT NULL,
        focus NVARCHAR(200) NOT NULL,
        created_at DATETIME2 NOT NULL CONSTRAINT DF_study_sessions_created_at DEFAULT (SYSUTCDATETIME()),
        CONSTRAINT FK_study_sessions_course FOREIGN KEY (course_id) REFERENCES dbo.courses(id) ON DELETE CASCADE,
        CONSTRAINT FK_study_sessions_user FOREIGN KEY (user_id) REFERENCES dbo.users(id) ON DELETE SET NULL
      );
    END;
  `);
}

async function loadSeedData() {
  return JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
}

async function readData() {
  const usersResult = await pool.request().query(
    "SELECT id, name, email, role, password_hash AS passwordHash, created_at AS createdAt FROM dbo.users ORDER BY created_at ASC"
  );
  const coursesResult = await pool.request().query("SELECT id, title, description FROM dbo.courses ORDER BY id ASC");
  const resourcesResult = await pool.request().query(
    "SELECT id, course_id AS courseId, title, type, content, created_at AS createdAt FROM dbo.resources ORDER BY created_at ASC"
  );
  const notesResult = await pool.request().query(
    "SELECT id, course_id AS courseId, resource_id AS resourceId, title, body, owner_id AS ownerId, created_at AS createdAt FROM dbo.notes ORDER BY created_at ASC"
  );
  const flashcardsResult = await pool.request().query(
    "SELECT id, course_id AS courseId, front, back, source_note_id AS sourceNoteId, created_at AS createdAt FROM dbo.flashcards ORDER BY created_at ASC"
  );
  const quizzesResult = await pool.request().query(
    "SELECT id, course_id AS courseId, title, questions, source_note_id AS sourceNoteId, created_at AS createdAt FROM dbo.quizzes ORDER BY created_at ASC"
  );
  const studySessionsResult = await pool.request().query(
    "SELECT id, course_id AS courseId, user_id AS userId, minutes, focus, created_at AS createdAt FROM dbo.study_sessions ORDER BY created_at ASC"
  );

  return {
    users: usersResult.recordset,
    courses: coursesResult.recordset,
    resources: resourcesResult.recordset,
    notes: notesResult.recordset,
    flashcards: flashcardsResult.recordset,
    quizzes: quizzesResult.recordset.map((quiz) => ({
      ...quiz,
      questions: typeof quiz.questions === "string" ? JSON.parse(quiz.questions) : quiz.questions
    })),
    studySessions: studySessionsResult.recordset
  };
}

async function writeData(data) {
  const connection = new sql.Transaction(pool);
  try {
    await connection.begin();

    for (const table of [
      TABLES.studySessions,
      TABLES.quizzes,
      TABLES.flashcards,
      TABLES.notes,
      TABLES.resources,
      TABLES.courses,
      TABLES.users
    ]) {
      await new sql.Request(connection).query(`DELETE FROM ${table}`);
    }

    for (const user of data.users) {
      const request = new sql.Request(connection);
      bindInputs(request, user, TABLE_SCHEMAS.users.schema);
      await request.query(TABLE_SCHEMAS.users.query);
    }

    for (const course of data.courses) {
      const request = new sql.Request(connection);
      bindInputs(request, course, TABLE_SCHEMAS.courses.schema);
      await request.query(TABLE_SCHEMAS.courses.query);
    }

    for (const resource of data.resources) {
      const request = new sql.Request(connection);
      bindInputs(request, resource, TABLE_SCHEMAS.resources.schema);
      await request.query(TABLE_SCHEMAS.resources.query);
    }

    for (const note of data.notes) {
      const request = new sql.Request(connection);
      bindInputs(request, note, TABLE_SCHEMAS.notes.schema);
      await request.query(TABLE_SCHEMAS.notes.query);
    }

    for (const card of data.flashcards) {
      const request = new sql.Request(connection);
      bindInputs(request, card, TABLE_SCHEMAS.flashcards.schema);
      await request.query(TABLE_SCHEMAS.flashcards.query);
    }

    for (const quiz of data.quizzes) {
      const request = new sql.Request(connection);
      bindInputs(
        request,
        {
          ...quiz,
          questions: quiz.questions || []
        },
        TABLE_SCHEMAS.quizzes.schema
      );
      await request.query(TABLE_SCHEMAS.quizzes.query);
    }

    for (const session of data.studySessions) {
      const request = new sql.Request(connection);
      bindInputs(request, session, TABLE_SCHEMAS.studySessions.schema);
      await request.query(TABLE_SCHEMAS.studySessions.query);
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  }
}

async function ensureSeedData() {
  const result = await pool.request().query("SELECT COUNT(*) AS count FROM dbo.users");
  if (Number(result.recordset[0]?.count || 0) > 0) return;
  await writeData(await loadSeedData());
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function id(prefix) {
  return `${prefix}-${crypto.randomBytes(4).toString("hex")}`;
}

function hashPassword(password) {
  return crypto.createHash("sha256").update(password).digest("hex");
}

function base64Url(input) {
  return Buffer.from(input).toString("base64url");
}

function signJwt(payload) {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64Url(JSON.stringify({ ...payload, exp: Date.now() + 1000 * 60 * 60 * 8 }));
  const signature = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

function verifyJwt(token) {
  if (!token) return null;
  const [header, body, signature] = token.split(".");
  if (!header || !body || !signature) return null;
  const expected = crypto.createHmac("sha256", JWT_SECRET).update(`${header}.${body}`).digest("base64url");
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  return payload.exp > Date.now() ? payload : null;
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function publicUser(user) {
  const { passwordHash, ...safeUser } = user;
  return safeUser;
}

function getUser(req, data) {
  const header = req.headers.authorization || "";
  const payload = verifyJwt(header.replace("Bearer ", ""));
  if (!payload) return null;
  return data.users.find((user) => user.id === payload.sub) || null;
}

function requireUser(req, res, data) {
  const user = getUser(req, data);
  if (!user) sendJson(res, 401, { error: "Authentication required." });
  return user;
}

function requireAdmin(req, res, data) {
  const user = requireUser(req, res, data);
  if (!user) return null;
  if (user.role !== "admin") {
    sendJson(res, 403, { error: "Admin role required." });
    return null;
  }
  return user;
}

function validateEntity(collection, body, data) {
  if (collection === "courses" && (!body.title || !body.description)) {
    return "title and description are required.";
  }
  if (collection === "resources" && (!body.courseId || !body.title || !body.type || !body.content)) {
    return "courseId, title, type, and content are required.";
  }
  if (collection === "notes" && (!body.courseId || !body.title || !body.body)) {
    return "courseId, title, and body are required.";
  }
  if (collection === "flashcards" && (!body.courseId || !body.front || !body.back)) {
    return "courseId, front, and back are required.";
  }
  if (collection === "quizzes" && (!body.courseId || !body.title || !Array.isArray(body.questions))) {
    return "courseId, title, and questions are required.";
  }
  if (collection === "studySessions" && (!body.courseId || !body.minutes || !body.focus)) {
    return "courseId, minutes, and focus are required.";
  }
  if (body.courseId && !data.courses.some((course) => course.id === body.courseId)) {
    return "courseId must reference an existing course.";
  }
  return null;
}

function getStudyModeConfig(mode) {
  switch (mode) {
    case "summary":
      return {
        label: "Summary Mode",
        instruction:
          "Return JSON with summary and keyPoints array. Keep keyPoints short and practical for study review."
      };
    case "study_plan":
      return {
        label: "Study Plan Mode",
        instruction:
          "Return JSON with summary and studyPlan array. studyPlan should be 3 concise steps a student can follow."
      };
    case "practice":
      return {
        label: "Practice Mode",
        instruction:
          "Return JSON with summary, flashcards[{front,back}], and quiz{title,questions[{prompt,options,answer}]}. Focus on practice questions."
      };
    case "study_pack":
    default:
      return {
        label: "Study Pack Mode",
        instruction:
          "Return JSON with summary, flashcards[{front,back}], and quiz{title,questions[{prompt,options,answer}]}."
      };
  }
}

function createLocalStudySet(note, mode = "study_pack") {
  const sentences = note.body
    .split(/[.!?]/)
    .map((item) => item.trim())
    .filter(Boolean);
  const mainIdea = sentences[0] || note.body.slice(0, 120);
  const detail = sentences[1] || mainIdea;

  if (mode === "summary") {
    return {
      provider: "LocalStudyPlugin",
      summary: `${note.title}: ${mainIdea}.`,
      keyPoints: [mainIdea, detail]
    };
  }

  if (mode === "study_plan") {
    return {
      provider: "LocalStudyPlugin",
      summary: `${note.title}: build a short review plan around ${mainIdea}.`,
      studyPlan: [
        `Read the note once and underline the core idea: ${mainIdea}.`,
        `Turn the second point into a recall question: ${detail}.`,
        `Quiz yourself without looking back, then review weak spots.`
      ]
    };
  }

  if (mode === "practice") {
    return {
      provider: "LocalStudyPlugin",
      summary: `${note.title}: practice the main idea and one supporting detail.`,
      keyPoints: [mainIdea, detail],
      flashcards: [
        { front: `What is the main idea of "${note.title}"?`, back: mainIdea },
        { front: "Which detail should you remember?", back: detail }
      ],
      quiz: {
        title: `${note.title} Practice Check`,
        questions: [
          {
            prompt: "According to the note, what should the learner focus on first?",
            options: [mainIdea, "Unrelated historical facts", "Only memorizing definitions", "Skipping review"],
            answer: mainIdea
          }
        ]
      }
    };
  }

  return {
    provider: "LocalStudyPlugin",
    summary: `${note.title}: ${mainIdea}.`,
    flashcards: [
      { front: `What is the main idea of "${note.title}"?`, back: mainIdea },
      { front: "Which detail should you remember?", back: detail }
    ],
    quiz: {
      title: `${note.title} Quick Check`,
      questions: [
        {
          prompt: "According to the note, what should the learner focus on?",
          options: [mainIdea, "Unrelated historical facts", "Only memorizing definitions", "Skipping review"],
          answer: mainIdea
        }
      ]
    }
  };
}

function parseJsonResponse(content) {
  const trimmed = String(content || "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

function createOpenAiMessages(note, modeConfig, mode) {
  return [
    {
      role: "system",
      content:
        "You are StudyMaterialPlugin. Return only valid JSON that matches the requested study output. " +
        "Do not wrap the JSON in markdown or add commentary."
    },
    {
      role: "user",
      content: JSON.stringify({
        mode,
        note: {
          title: note.title,
          body: note.body,
          courseId: note.courseId
        },
        instruction: modeConfig.instruction
      })
    }
  ];
}

function normalizeAiConfig(input = {}) {
  const provider = String(input.provider || AI_PROVIDER || "custom").toLowerCase();
  const baseUrlDefault = provider === "gemini" ? GEMINI_BASE_URL : OPENAI_BASE_URL;
  const apiKeyDefault = provider === "gemini" ? GEMINI_API_KEY : OPENAI_API_KEY;
  const modelDefault = provider === "gemini" ? GEMINI_MODEL : OPENAI_MODEL;
  return {
    provider,
    baseUrl: String(input.baseUrl || baseUrlDefault || "").trim().replace(/\/+$/, ""),
    apiKey: String(input.apiKey || apiKeyDefault || "").trim(),
    model: String(input.model || modelDefault || "").trim()
  };
}

function createGeminiPayload(note, modeConfig, mode) {
  return {
    systemInstruction: {
      parts: [
        {
          text:
            "You are StudyMaterialPlugin. Return only valid JSON that matches the requested study output. " +
            "Do not wrap the JSON in markdown or add commentary."
        }
      ]
    },
    contents: [
      {
        role: "user",
        parts: [
          {
            text: JSON.stringify({
              mode,
              note: {
                title: note.title,
                body: note.body,
                courseId: note.courseId
              },
              instruction: modeConfig.instruction
            })
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: "application/json"
    }
  };
}

async function callOpenAiCompatibleStudyPlugin(note, modeConfig, mode, aiConfig = {}) {
  const config = normalizeAiConfig(aiConfig);
  if (!config.apiKey || !config.baseUrl || !config.model) return createLocalStudySet(note, mode);

  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.apiKey}`
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: createOpenAiMessages(note, modeConfig, mode)
    })
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    console.error("OpenAI request failed:", response.status, errorText);
    return createLocalStudySet(note, mode);
  }

  const payload = await response.json();
  const content = payload?.choices?.[0]?.message?.content;
  if (!content) {
    console.error("OpenAI response missing message content:", JSON.stringify(payload));
    return createLocalStudySet(note, mode);
  }

  try {
    const parsed = parseJsonResponse(content);
    const providerName = config.provider === "custom" ? "Custom" : "OpenAI";
    return parsed.summary ? { provider: providerName, model: config.model, ...parsed } : createLocalStudySet(note, mode);
  } catch (error) {
    console.error("OpenAI response parse failed:", error.message, content);
    return createLocalStudySet(note, mode);
  }
}

async function callGeminiStudyPlugin(note, modeConfig, mode, aiConfig = {}) {
  const config = normalizeAiConfig({ provider: "gemini", ...aiConfig });
  if (!config.apiKey || !config.baseUrl || !config.model) return createLocalStudySet(note, mode);

  const response = await fetch(
    `${config.baseUrl}/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(createGeminiPayload(note, modeConfig, mode))
    }
  );

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    console.error("Gemini request failed:", response.status, errorText);
    return createLocalStudySet(note, mode);
  }

  const payload = await response.json();
  const content = payload?.candidates?.[0]?.content?.parts?.map((part) => part?.text || "").join("").trim();
  if (!content) {
    console.error("Gemini response missing message content:", JSON.stringify(payload));
    return createLocalStudySet(note, mode);
  }

  try {
    const parsed = parseJsonResponse(content);
    return parsed.summary ? { provider: "Gemini", model: config.model, ...parsed } : createLocalStudySet(note, mode);
  } catch (error) {
    console.error("Gemini response parse failed:", error.message, content);
    return createLocalStudySet(note, mode);
  }
}

async function runStudyPlugin(note, mode = "study_pack", aiConfig = {}) {
  const modeConfig = getStudyModeConfig(mode);
  const config = normalizeAiConfig(aiConfig);
  if (config.provider === "gemini") return callGeminiStudyPlugin(note, modeConfig, mode, config);
  return callOpenAiCompatibleStudyPlugin(note, modeConfig, mode, config);
}

async function testAiConnection(aiConfig = {}) {
  const config = normalizeAiConfig(aiConfig);
  if (config.provider === "gemini") {
    const response = await fetch(
      `${config.baseUrl}/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: "Reply only with JSON: {\"ok\":true}" }]
          },
          contents: [{ role: "user", parts: [{ text: "Check connection." }] }],
          generationConfig: { temperature: 0, responseMimeType: "application/json" }
        })
      }
    );

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new Error(`Gemini request failed: ${response.status} ${errorText}`);
    }
    return { ok: true, provider: "Gemini", model: config.model };
  }

  const response = await fetch(`${config.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.apiKey}`
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0,
      messages: [{ role: "user", content: "Reply only with JSON: {\"ok\":true}" }]
    })
  });

  if (!response.ok) {
    const errorText = await response.text().catch(() => "");
    throw new Error(`API request failed: ${response.status} ${errorText}`);
  }

  return { ok: true, provider: config.provider === "custom" ? "Custom" : "OpenAI", model: config.model };
}

function buildStats(data) {
  const byCourse = data.courses.map((course) => ({
    courseId: course.id,
    title: course.title,
    notes: data.notes.filter((note) => note.courseId === course.id).length,
    flashcards: data.flashcards.filter((card) => card.courseId === course.id).length,
    quizzes: data.quizzes.filter((quiz) => quiz.courseId === course.id).length,
    minutes: data.studySessions
      .filter((session) => session.courseId === course.id)
      .reduce((total, session) => total + Number(session.minutes || 0), 0)
  }));

  return {
    totals: {
      users: data.users.length,
      courses: data.courses.length,
      resources: data.resources.length,
      notes: data.notes.length,
      flashcards: data.flashcards.length,
      quizzes: data.quizzes.length,
      studyMinutes: data.studySessions.reduce((total, session) => total + Number(session.minutes || 0), 0)
    },
    byCourse
  };
}

async function deleteGeneratedStudyContentByNoteId(noteId) {
  await pool.request().input("noteId", sql.NVarChar(50), noteId).query(
    "DELETE FROM dbo.flashcards WHERE source_note_id = @noteId; DELETE FROM dbo.quizzes WHERE source_note_id = @noteId;"
  );
}

async function deleteNoteById(noteId) {
  await deleteGeneratedStudyContentByNoteId(noteId);
  await pool.request().input("noteId", sql.NVarChar(50), noteId).query("DELETE FROM dbo.notes WHERE id = @noteId");
}

async function deleteResourceById(resourceId) {
  await pool.request().input("resourceId", sql.NVarChar(50), resourceId).query(
    "UPDATE dbo.notes SET resource_id = NULL WHERE resource_id = @resourceId; DELETE FROM dbo.resources WHERE id = @resourceId;"
  );
}

async function deleteCourseById(courseId) {
  const noteRows = await pool.request().input("courseId", sql.NVarChar(50), courseId).query(
    "SELECT id FROM dbo.notes WHERE course_id = @courseId ORDER BY created_at ASC"
  );

  for (const note of noteRows.recordset) {
    await deleteNoteById(note.id);
  }

  await pool.request().input("courseId", sql.NVarChar(50), courseId).query(
    "DELETE FROM dbo.study_sessions WHERE course_id = @courseId; DELETE FROM dbo.resources WHERE course_id = @courseId; DELETE FROM dbo.courses WHERE id = @courseId;"
  );
}

async function deleteUserById(userId) {
  const noteRows = await pool.request().input("userId", sql.NVarChar(50), userId).query(
    "SELECT id FROM dbo.notes WHERE owner_id = @userId ORDER BY created_at ASC"
  );

  for (const note of noteRows.recordset) {
    await deleteNoteById(note.id);
  }

  await pool.request().input("userId", sql.NVarChar(50), userId).query(
    "DELETE FROM dbo.study_sessions WHERE user_id = @userId; DELETE FROM dbo.users WHERE id = @userId;"
  );
}

async function handleAuth(req, res, data, url) {
  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    const body = await readBody(req);
    const user = data.users.find((item) => item.email === body.email);
    if (!user || user.passwordHash !== hashPassword(body.password || "")) {
      return sendJson(res, 401, { error: "Invalid email or password." });
    }
    return sendJson(res, 200, {
      token: signJwt({ sub: user.id, role: user.role, email: user.email }),
      user: publicUser(user)
    });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/register") {
    const body = await readBody(req);
    if (!body.name || !body.email || !body.password) {
      return sendJson(res, 400, { error: "name, email, and password are required." });
    }
    if (data.users.some((user) => user.email === body.email)) {
      return sendJson(res, 409, { error: "Email already exists." });
    }
    const user = {
      id: id("user"),
      name: body.name.trim(),
      email: body.email.trim(),
      role: "student",
      passwordHash: hashPassword(body.password),
      createdAt: new Date().toISOString()
    };
    data.users.push(user);
    await writeData(data);
    return sendJson(res, 201, {
      token: signJwt({ sub: user.id, role: user.role, email: user.email }),
      user: publicUser(user)
    });
  }

  if (req.method === "GET" && url.pathname === "/api/auth/me") {
    const user = requireUser(req, res, data);
    if (!user) return;
    return sendJson(res, 200, { user: publicUser(user) });
  }

  return null;
}

async function handleCrud(req, res, data, url) {
  const parts = url.pathname.split("/").filter(Boolean);
  const collection = parts[1];
  const itemId = parts[2];
  const config = COLLECTIONS[collection];
  if (!config) return false;

  const user = config.adminOnly ? requireAdmin(req, res, data) : requireUser(req, res, data);
  if (!user) return true;

  if (req.method === "GET" && !itemId) {
    const items = collection === "users" ? data.users.map(publicUser) : data[collection];
    sendJson(res, 200, items);
    return true;
  }

  if (req.method === "POST" && !itemId) {
    const body = await readBody(req);
    const error = collection === "users" ? null : validateEntity(collection, body, data);
    if (error) return sendJson(res, 400, { error });

    const item =
      collection === "users"
        ? {
            id: id("user"),
            name: body.name,
            email: body.email,
            role: body.role || "student",
            passwordHash: hashPassword(body.password || "student123"),
            createdAt: new Date().toISOString()
          }
        : { id: id(config.prefix), ...body, createdAt: body.createdAt || new Date().toISOString() };
    data[collection].unshift(item);
    await writeData(data);
    sendJson(res, 201, collection === "users" ? publicUser(item) : item);
    return true;
  }

  const index = data[collection].findIndex((item) => item.id === itemId);
  if (index === -1) {
    sendJson(res, 404, { error: "Item not found." });
    return true;
  }

  if (req.method === "PATCH") {
    const body = await readBody(req);
    const next = { ...data[collection][index], ...body, id: itemId };
    if (collection === "users") {
      if (body.password) next.passwordHash = hashPassword(body.password);
      delete next.password;
    } else {
      const error = validateEntity(collection, next, data);
      if (error) return sendJson(res, 400, { error });
    }
    data[collection][index] = next;
    await writeData(data);
    sendJson(res, 200, collection === "users" ? publicUser(next) : next);
    return true;
  }

  if (req.method === "DELETE") {
    data[collection].splice(index, 1);
    await writeData(data);
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}

async function handleApi(req, res, url) {
  const data = await readData();

  const authHandled = await handleAuth(req, res, data, url);
  if (authHandled !== null) return;

  if (req.method === "GET" && url.pathname === "/api/overview") {
    const user = requireUser(req, res, data);
    if (!user) return;
    return sendJson(res, 200, { ...data, users: data.users.map(publicUser), stats: buildStats(data) });
  }

  if (req.method === "GET" && url.pathname === "/api/dashboard") {
    const user = requireUser(req, res, data);
    if (!user) return;
    return sendJson(res, 200, buildStats(data));
  }

  if (req.method === "POST" && url.pathname === "/api/ai/generate") {
    const user = requireUser(req, res, data);
    if (!user) return;
    const body = await readBody(req);
    const note = data.notes.find((item) => item.id === body.noteId);
    if (!note) return sendJson(res, 404, { error: "Note not found." });

    const mode = body.mode || "study_pack";
    const modeConfig = getStudyModeConfig(mode);
    const studySet = await runStudyPlugin(note, mode, body.aiConfig || {});
    const flashcards = Array.isArray(studySet.flashcards)
      ? studySet.flashcards.map((card) => ({
          id: id("card"),
          courseId: note.courseId,
          front: card.front,
          back: card.back,
          sourceNoteId: note.id,
          createdAt: new Date().toISOString()
        }))
      : [];
    const quiz = studySet.quiz
      ? {
          id: id("quiz"),
          courseId: note.courseId,
          title: studySet.quiz.title,
          questions: studySet.quiz.questions,
          sourceNoteId: note.id,
          createdAt: new Date().toISOString()
        }
      : null;

    if (flashcards.length) data.flashcards.unshift(...flashcards);
    if (quiz) data.quizzes.unshift(quiz);
    await writeData(data);
    return sendJson(res, 201, {
      summary: studySet.summary,
      provider: studySet.provider,
      mode,
      modeLabel: modeConfig.label,
      keyPoints: studySet.keyPoints || [],
      studyPlan: studySet.studyPlan || [],
      flashcards,
      quiz
    });
  }

  if (req.method === "POST" && url.pathname === "/api/ai/check") {
    const user = requireUser(req, res, data);
    if (!user) return;
    const body = await readBody(req);
    try {
      const result = await testAiConnection(body.aiConfig || {});
      return sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: error.message });
    }
  }

  if (await handleCrud(req, res, data, url)) return;
  return sendJson(res, 404, { error: "API route not found." });
}

async function serveStatic(req, res, url) {
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, requested));

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  try {
    const file = await fs.readFile(filePath);
    res.writeHead(200, { "content-type": CONTENT_TYPES[path.extname(filePath)] || "text/plain; charset=utf-8" });
    res.end(file);
  } catch {
    res.writeHead(404);
    res.end("Not found");
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith("/api/")) {
      await handleApi(req, res, url);
      return;
    }
    await serveStatic(req, res, url);
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

async function start() {
  await initializeDatabase();
  await ensureSeedData();
  server.listen(PORT, () => {
    console.log(`AI Study Companion is running at http://localhost:${PORT}`);
  });
}

start().catch((error) => {
  console.error("Failed to start server:", error);
  process.exit(1);
});
