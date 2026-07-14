// Klient API info-car.pl — logowanie OAuth2 i pobieranie harmonogramu egzaminów WORD.
//
// Wszystkie ścieżki i kształty żądań pochodzą z odtworzenia oficjalnej aplikacji
// info-car.pl (frontend Angular). Używamy wyłącznie wbudowanych modułów Node —
// bez zewnętrznych zależności.

const BASE = "https://info-car.pl";

// Prosty "słoik" na ciasteczka: parsuje nagłówki Set-Cookie i buduje nagłówek Cookie.
export class CookieJar {
  constructor() {
    this.cookies = new Map();
  }

  storeFromResponse(response) {
    // Node udostępnia wszystkie Set-Cookie przez getSetCookie().
    const raw =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie")].filter(Boolean);
    for (const line of raw) {
      const [pair] = line.split(";");
      const idx = pair.indexOf("=");
      if (idx === -1) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      if (name) this.cookies.set(name, value);
    }
  }

  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }

  // Buduje słoik z nagłówka Cookie skopiowanego z przeglądarki: "a=1; b=2".
  static fromHeader(cookieHeader) {
    const jar = new CookieJar();
    for (const part of String(cookieHeader).split(";")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      const name = part.slice(0, idx).trim();
      const value = part.slice(idx + 1).trim();
      if (name) jar.cookies.set(name, value);
    }
    return jar;
  }
}

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36";

function extractCsrf(html) {
  const m = html.match(/name="_csrf"\s+value="([^"]+)"/);
  return m ? m[1] : null;
}

// Loguje się formularzem OAuth2 i zwraca access_token z cichego przekierowania.
export async function login(username, password) {
  const jar = new CookieJar();

  // 1) Pobierz stronę logowania -> token _csrf + ciasteczko sesji.
  const loginPage = await fetch(`${BASE}/oauth2/login`, {
    headers: { "User-Agent": UA, Accept: "text/html" },
    redirect: "manual",
  });
  jar.storeFromResponse(loginPage);
  const html = await loginPage.text();
  const csrf = extractCsrf(html);
  if (!csrf) {
    throw new Error(
      "Nie znaleziono tokenu _csrf na stronie logowania — strona mogła się zmienić.",
    );
  }

  // 2) Wyślij dane logowania.
  const body = new URLSearchParams({ username, password, _csrf: csrf });
  const loginResp = await fetch(`${BASE}/oauth2/login`, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: jar.header(),
      Origin: BASE,
      Referer: `${BASE}/oauth2/login`,
    },
    body,
    redirect: "manual",
  });
  jar.storeFromResponse(loginResp);

  // Po poprawnym logowaniu następuje 302. Powrót na /oauth2/login (albo ?error)
  // oznacza błędne dane albo dodatkową weryfikację (np. CAPTCHA).
  const location = loginResp.headers.get("location") || "";
  if (loginResp.status !== 302 || /login($|\?|error)/i.test(location)) {
    throw new Error(
      `Logowanie odrzucone (status ${loginResp.status}). Sprawdź login/hasło. ` +
        "Jeśli dane są poprawne, info-car mógł włączyć dodatkową weryfikację — " +
        "użyj wtedy trybu tokenu (ACCESSTOKEN), patrz README.",
    );
  }

  return await getToken(jar);
}

// Cichy przepływ authorize (prompt=none) — wymienia ciasteczko sesji na access_token.
export async function getToken(jar) {
  const params = new URLSearchParams({
    response_type: "id_token token",
    client_id: "client",
    redirect_uri: `${BASE}/new/assets/refresh.html`,
    scope: "openid profile email resource.read",
    prompt: "none",
    // nonce/state muszą być obecne; wartości dowolne (weryfikuje je frontend, nie my).
    nonce: randomToken(),
    state: randomToken(),
  });

  const resp = await fetch(`${BASE}/oauth2/authorize?${params}`, {
    headers: { "User-Agent": UA, Cookie: jar.header() },
    redirect: "manual",
  });
  jar.storeFromResponse(resp);

  const location = resp.headers.get("location") || "";
  const frag = location.includes("#") ? location.split("#")[1] : "";
  const hash = new URLSearchParams(frag);
  const token = hash.get("access_token");
  if (!token) {
    if (frag.includes("login_required")) {
      throw new Error(
        "Sesja wygasła (login_required) — trzeba zalogować się ponownie.",
      );
    }
    throw new Error(`Nie udało się uzyskać tokenu (przekierowanie: ${location}).`);
  }
  return { accessToken: token, expiresIn: Number(hash.get("expires_in")) || 0, jar };
}

// Pobiera harmonogram egzaminów dla jednego WORD-u w zadanym oknie dat.
// category: np. "B"; wordId: liczba/identyfikator ośrodka; daysAhead: ile dni w przód.
export async function getExamSchedule(accessToken, { category, wordId, daysAhead = 60 }) {
  const start = new Date();
  start.setDate(start.getDate() + 1); // od jutra
  const end = new Date();
  end.setDate(end.getDate() + daysAhead);

  const resp = await fetch(`${BASE}/api/word/word-centers/exam-schedule`, {
    method: "PUT",
    headers: {
      "User-Agent": UA,
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      category,
      startDate: start.toISOString(),
      endDate: end.toISOString(),
      wordId: String(wordId),
    }),
  });

  // Uwaga: info-car zwraca 404 także dla braku/nieważnego tokenu (endpoint się "ukrywa"),
  // nie tylko 401/403. Poprawnie uwierzytelnione żądanie zawsze daje 200 (choćby pusty
  // harmonogram), więc 404 traktujemy jako problem z autoryzacją i wymuszamy przelogowanie.
  if (resp.status === 401 || resp.status === 403 || resp.status === 404) {
    const err = new Error("Token odrzucony / wygasł / brak autoryzacji (HTTP " + resp.status + ").");
    err.code = "AUTH";
    throw err;
  }
  if (!resp.ok) {
    throw new Error(`Błąd pobierania harmonogramu: HTTP ${resp.status}`);
  }
  return await resp.json();
}

// Pobiera publiczną listę ośrodków WORD (bez logowania). Przydatne do znalezienia wordId.
export async function listWordCenters() {
  const resp = await fetch(`${BASE}/api/word/word-centers`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
  });
  if (!resp.ok) throw new Error(`Nie udało się pobrać listy WORD: HTTP ${resp.status}`);
  return await resp.json();
}

// Wyciąga z odpowiedzi listę konkretnych wolnych terminów (dzień + godzina).
export function extractFreeSlots(schedule, category) {
  const days = schedule?.schedule?.scheduledDays || [];
  const slots = [];
  for (const day of days) {
    for (const hour of day.scheduledHours || []) {
      const kinds = [];
      if (hour.practiceExams?.length) kinds.push("praktyczny");
      if (hour.theoryExams?.length) kinds.push("teoretyczny");
      if (hour.linkedExamsDto?.length) kinds.push("teoria+praktyka");
      if (kinds.length) {
        slots.push({
          category,
          day: day.day,
          time: hour.time,
          kinds,
          places: hour.places ?? null,
        });
      }
    }
  }
  return slots;
}

function randomToken() {
  // Node >= 19 ma globalne crypto.getRandomValues.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
