const state = {
  token: localStorage.getItem("studyToken"),
  user: JSON.parse(localStorage.getItem("studyUser") || "null"),
  data: null,
  route: "dashboard",
  aiConfig: null
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const AI_CONFIG_STORAGE = "studyAiConfig";

const DEFAULT_AI_CONFIG = {
  provider: "custom",
  baseUrl: "https://bboluo.com/v1",
  apiKey: "",
  model: "[L]gemini-3-flash-preview"
};

function loadAiConfig() {
  try {
    return { ...DEFAULT_AI_CONFIG, ...(JSON.parse(localStorage.getItem(AI_CONFIG_STORAGE) || "null") || {}) };
  } catch {
    return { ...DEFAULT_AI_CONFIG };
  }
}

function saveAiConfig(config) {
  state.aiConfig = { ...DEFAULT_AI_CONFIG, ...config };
  localStorage.setItem(AI_CONFIG_STORAGE, JSON.stringify(state.aiConfig));
}

function getAiConfigFromForm() {
  return {
    provider: $("#aiProvider").value,
    baseUrl: $("#aiBaseUrl").value.trim(),
    apiKey: $("#aiApiKey").value.trim(),
    model: $("#aiModel").value.trim()
  };
}

function applyAiConfigToForm(config) {
  if (!$("#aiConfigForm")) return;
  $("#aiProvider").value = config.provider || DEFAULT_AI_CONFIG.provider;
  $("#aiBaseUrl").value = config.baseUrl || DEFAULT_AI_CONFIG.baseUrl;
  $("#aiApiKey").value = config.apiKey || "";
  $("#aiModel").value = config.model || DEFAULT_AI_CONFIG.model;
  $("#aiConnStatus").textContent = $("#aiProvider").value === "custom" ? "Custom" : $("#aiProvider").value;
}

function syncAiConfigFromForm() {
  saveAiConfig(getAiConfigFromForm());
  $("#aiConnStatus").textContent = $("#aiProvider").value === "custom" ? "Custom" : $("#aiProvider").value;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      "content-type": "application/json",
      ...(state.token ? { authorization: `Bearer ${state.token}` } : {})
    },
    ...options
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Request failed.");
  return body;
}

function saveSession(auth) {
  state.token = auth.token;
  state.user = auth.user;
  localStorage.setItem("studyToken", auth.token);
  localStorage.setItem("studyUser", JSON.stringify(auth.user));
}

function clearSession() {
  state.token = null;
  state.user = null;
  localStorage.removeItem("studyToken");
  localStorage.removeItem("studyUser");
}

function courseTitle(courseId) {
  return state.data.courses.find((course) => course.id === courseId)?.title || "Unknown course";
}

function options(items, label) {
  return items.map((item) => `<option value="${item.id}">${label(item)}</option>`).join("");
}

function showRoute(route) {
  if (route === "admin" && state.user.role !== "admin") route = "dashboard";
  state.route = route;
  $$("[data-page]").forEach((page) => page.classList.toggle("hidden", page.dataset.page !== route));
  $$("[data-route]").forEach((tab) => tab.classList.toggle("active", tab.dataset.route === route));
}

function renderShell() {
  $("#authView").classList.toggle("hidden", Boolean(state.token));
  $("#appView").classList.toggle("hidden", !state.token);
  if (state.user) $("#currentUser").textContent = `${state.user.name} · ${state.user.role}`;
  $("[data-route='admin']").classList.toggle("hidden", state.user?.role !== "admin");
}

function renderStats() {
  const totals = state.data.stats.totals;
  const stats = [
    ["Users", totals.users],
    ["Courses", totals.courses],
    ["Resources", totals.resources],
    ["Notes", totals.notes],
    ["Flashcards", totals.flashcards],
    ["Quizzes", totals.quizzes],
    ["Study Minutes", totals.studyMinutes]
  ];
  $("#statGrid").innerHTML = stats.map(([label, value]) => `<article class="stat"><span>${label}</span><strong>${value}</strong></article>`).join("");
}

function drawChart() {
  const canvas = $("#courseChart");
  const ctx = canvas.getContext("2d");
  const width = (canvas.width = canvas.clientWidth * devicePixelRatio);
  const height = (canvas.height = 220 * devicePixelRatio);
  ctx.scale(devicePixelRatio, devicePixelRatio);
  ctx.clearRect(0, 0, width, height);

  const rows = state.data.stats.byCourse;
  const max = Math.max(1, ...rows.map((row) => row.notes + row.flashcards + row.quizzes));
  const barWidth = 42;
  const gap = 34;
  const baseY = 170;

  ctx.font = "13px system-ui";
  ctx.fillStyle = "#66717b";
  ctx.fillText("Notes + Flashcards + Quizzes by course", 10, 22);

  rows.forEach((row, index) => {
    const x = 28 + index * (barWidth + gap);
    const value = row.notes + row.flashcards + row.quizzes;
    const h = Math.round((value / max) * 115);
    ctx.fillStyle = "#286b62";
    ctx.fillRect(x, baseY - h, barWidth, h);
    ctx.fillStyle = "#c77735";
    ctx.fillText(String(value), x + 12, baseY - h - 8);
    ctx.fillStyle = "#1e2428";
    ctx.fillText(row.title.slice(0, 14), x - 8, baseY + 22);
  });
}

function renderCourses() {
  $("#courseCount").textContent = state.data.courses.length;
  $("#courseGrid").innerHTML = state.data.courses
    .map((course) => {
      const row = state.data.stats.byCourse.find((item) => item.courseId === course.id);
      return `
        <article class="course-card">
          <h3>${course.title}</h3>
          <p>${course.description}</p>
          <p class="meta">${row.notes} notes · ${row.flashcards} cards · ${row.minutes} minutes</p>
        </article>
      `;
    })
    .join("");
}

function renderForms() {
  const courseOptions = options(state.data.courses, (course) => course.title);
  $("#noteCourse").innerHTML = courseOptions;
  $("#resourceCourse").innerHTML = courseOptions;
  $("#sessionCourse").innerHTML = courseOptions;
  $("#aiNote").innerHTML = options(state.data.notes, (note) => `${note.title} (${courseTitle(note.courseId)})`);
  if (!state.aiConfig) state.aiConfig = loadAiConfig();
  applyAiConfigToForm(state.aiConfig);
  if (!$("#aiMode").value) $("#aiMode").value = "study_pack";
}

function renderLists() {
  $("#notes").innerHTML = state.data.notes
    .map((note) => `<article class="item"><h3>${note.title}</h3><p>${note.body}</p><p class="meta">${courseTitle(note.courseId)}</p></article>`)
    .join("");
  $("#resources").innerHTML = state.data.resources
    .map((res) => `<article class="item"><h3>${res.title}</h3><p>${res.content}</p><p class="meta">${courseTitle(res.courseId)} · ${res.type}</p></article>`)
    .join("");
  $("#sessions").innerHTML = state.data.studySessions
    .map((session) => `<article class="item"><h3>${session.focus}</h3><p class="meta">${courseTitle(session.courseId)} · ${session.minutes} minutes</p></article>`)
    .join("");
  $("#flashcards").innerHTML = state.data.flashcards
    .map((card) => `<article class="item"><h3>${card.front}</h3><p class="answer">${card.back}</p><p class="meta">${courseTitle(card.courseId)}</p></article>`)
    .join("");
  $("#quizzes").innerHTML = state.data.quizzes
    .map((quiz) => {
      const first = quiz.questions[0] || { prompt: "No question", options: [], answer: "" };
      return `<article class="item"><h3>${quiz.title}</h3><p>${first.prompt}</p><p class="meta">${first.options.join(" / ")}</p><p class="answer">Answer: ${first.answer}</p></article>`;
    })
    .join("");
  $("#users").innerHTML = state.data.users
    .map((user) => `<article class="item row"><div><h3>${user.name}</h3><p class="meta">${user.email} · ${user.role}</p></div><button data-delete-user="${user.id}" class="danger">Delete</button></article>`)
    .join("");
  $("#cardCount").textContent = state.data.flashcards.length;
  $("#quizCount").textContent = state.data.quizzes.length;
}

function renderAiExtras(result) {
  const extras = [];

  if (Array.isArray(result.keyPoints) && result.keyPoints.length) {
    extras.push(`
      <article class="item">
        <h3>Key points</h3>
        <ul>${result.keyPoints.map((item) => `<li>${item}</li>`).join("")}</ul>
      </article>
    `);
  }

  if (Array.isArray(result.studyPlan) && result.studyPlan.length) {
    extras.push(`
      <article class="item">
        <h3>Study plan</h3>
        <ol>${result.studyPlan.map((item) => `<li>${item}</li>`).join("")}</ol>
      </article>
    `);
  }

  if (extras.length === 0) {
    extras.push(`
      <article class="item">
        <h3>What this mode produced</h3>
        <p class="meta">This mode focuses on flashcards and quizzes, so the results will appear in the Flashcards and Quizzes panels below.</p>
      </article>
    `);
  }

  $("#aiExtras").innerHTML = extras.join("");
}

function render() {
  renderShell();
  if (!state.data) return;
  renderStats();
  renderCourses();
  renderForms();
  renderLists();
  drawChart();
  showRoute(state.route);
}

async function load() {
  if (!state.token) {
    renderShell();
    return;
  }
  try {
    state.data = await api("/api/overview");
    render();
  } catch {
    clearSession();
    renderShell();
  }
}

async function postJson(path, payload) {
  await api(path, { method: "POST", body: JSON.stringify(payload) });
  await load();
}

$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const auth = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: $("#loginEmail").value, password: $("#loginPassword").value })
    });
    saveSession(auth);
    await load();
  } catch (error) {
    $("#authMessage").textContent = error.message;
  }
});

$("#registerForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    name: $("#registerName").value,
    email: $("#registerEmail").value,
    password: $("#registerPassword").value
  };
  if (!payload.name || !payload.email || !payload.password) return;
  const auth = await api("/api/auth/register", { method: "POST", body: JSON.stringify(payload) });
  saveSession(auth);
  await load();
});

$("#logoutButton").addEventListener("click", () => {
  clearSession();
  state.data = null;
  renderShell();
});

$$("[data-route]").forEach((tab) => tab.addEventListener("click", () => showRoute(tab.dataset.route)));

$("#noteForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await postJson("/api/notes", {
    courseId: $("#noteCourse").value,
    title: $("#noteTitle").value,
    body: $("#noteBody").value,
    ownerId: state.user.id
  });
  event.target.reset();
});

$("#resourceForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await postJson("/api/resources", {
    courseId: $("#resourceCourse").value,
    type: $("#resourceType").value,
    title: $("#resourceTitle").value,
    content: $("#resourceContent").value
  });
  event.target.reset();
});

$("#sessionForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await postJson("/api/studySessions", {
    courseId: $("#sessionCourse").value,
    minutes: Number($("#sessionMinutes").value),
    focus: $("#sessionFocus").value,
    userId: state.user.id
  });
  event.target.reset();
  $("#sessionMinutes").value = 25;
});

$("#aiConfigForm").addEventListener("input", syncAiConfigFromForm);
$("#aiConfigForm").addEventListener("change", syncAiConfigFromForm);

$("#aiSavePreset").addEventListener("click", () => {
  syncAiConfigFromForm();
  $("#aiConfigMessage").textContent = "Current API configuration saved.";
});

$("#aiCheckConnection").addEventListener("click", async () => {
  $("#aiConfigMessage").textContent = "Checking connection...";
  try {
    syncAiConfigFromForm();
    const result = await api("/api/ai/check", {
      method: "POST",
      body: JSON.stringify({ aiConfig: state.aiConfig })
    });
    $("#aiConfigMessage").textContent = `Connection successful: ${result.provider} / ${result.model}`;
  } catch (error) {
    $("#aiConfigMessage").textContent = error.message;
  }
});

$("#aiForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("#aiResult").textContent = "Generating...";
  syncAiConfigFromForm();
  const result = await api("/api/ai/generate", {
    method: "POST",
    body: JSON.stringify({ noteId: $("#aiNote").value, mode: $("#aiMode").value, aiConfig: state.aiConfig })
  });
  $("#aiResult").textContent = `${result.provider} (${result.modeLabel || result.mode}): ${result.summary}`;
  renderAiExtras(result);
  await load();
});

$("#userForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  await postJson("/api/users", {
    name: $("#userName").value,
    email: $("#userEmail").value,
    role: $("#userRole").value,
    password: $("#userPassword").value || "student123"
  });
  event.target.reset();
});

$("#users").addEventListener("click", async (event) => {
  const id = event.target.dataset.deleteUser;
  if (!id) return;
  await api(`/api/users/${id}`, { method: "DELETE" });
  await load();
});

window.addEventListener("resize", () => state.data && drawChart());
load();
