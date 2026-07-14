#!/usr/bin/env node
// Monitor wolnych terminów egzaminu na prawo jazdy w info-car.pl.
//
// Użycie:
//   node monitor.mjs list-words [fraza]   -> wypisuje ośrodki WORD i ich wordId
//   node monitor.mjs check                -> jednorazowe sprawdzenie
//   node monitor.mjs watch                -> pętla: sprawdza co interval i powiadamia
//
// Konfiguracja: info-car-monitor/config.json (patrz config.example.json i README.md).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  CookieJar,
  login,
  getToken,
  getExamSchedule,
  listWordCenters,
  extractFreeSlots,
} from "./infocar.mjs";
import { notifyAll } from "./notify.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = process.env.INFOCAR_CONFIG || join(__dirname, "config.json");

function loadConfig() {
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") {
      console.error(
        `Brak pliku konfiguracji: ${CONFIG_PATH}\n` +
          "Skopiuj config.example.json do config.json i uzupełnij dane.",
      );
      process.exit(1);
    }
    throw new Error(`Błąd wczytywania config.json: ${e.message}`);
  }
}

// Sesja tokenu: trzyma access_token i słoik ciasteczek, potrafi się odświeżyć.
class Session {
  constructor(config) {
    this.config = config;
    this.accessToken = config.auth?.accessToken || null;
    // Tryb mObywatel / Węzeł Krajowy: wklejone ciasteczko sesji pozwala cicho
    // odnawiać token tak długo, jak żyje sesja SSO w przeglądarce.
    this.jar = config.auth?.cookie ? CookieJar.fromHeader(config.auth.cookie) : null;
    this.expiresAt = 0;
  }

  async ensureToken(force = false) {
    const now = Date.now();
    // Token wciąż ważny (30 s zapasu) i nie wymuszamy odświeżenia.
    if (!force && this.accessToken && now < this.expiresAt - 30_000) {
      return this.accessToken;
    }
    // Mamy ciasteczka (z logowania hasłem lub wklejone z przeglądarki) -> cicho odśwież.
    if (this.jar) {
      const fromPastedCookie = !!this.config.auth?.cookie;
      try {
        const { accessToken, expiresIn } = await getToken(this.jar);
        this.accessToken = accessToken;
        this.expiresAt = Date.now() + expiresIn * 1000;
        return this.accessToken;
      } catch (e) {
        this.jar = null; // sesja padła
        // Ciasteczko wklejone ręcznie i brak innego sposobu logowania (tryb mObywatel)
        // -> jasny komunikat zamiast mylącego "brak danych logowania".
        if (fromPastedCookie && !(this.config.auth?.username && this.config.auth?.password)) {
          throw new Error(
            "Sesja z wklejonego ciasteczka wygasła (" + e.message + "). " +
              "Zaloguj się ponownie w przeglądarce (mObywatel) i wklej nowe auth.cookie do config.json.",
          );
        }
        // W innym wypadku spróbuj pełnego logowania niżej.
      }
    }
    // Pełne logowanie loginem i hasłem.
    if (this.config.auth?.username && this.config.auth?.password) {
      const { accessToken, expiresIn, jar } = await login(
        this.config.auth.username,
        this.config.auth.password,
      );
      this.accessToken = accessToken;
      this.jar = jar;
      this.expiresAt = Date.now() + expiresIn * 1000;
      return this.accessToken;
    }
    // Tryb tokenu wklejonego ręcznie — bez możliwości odświeżenia.
    if (this.accessToken) {
      if (force) {
        throw new Error(
          "Wklejony accessToken wygasł. Zaloguj się w przeglądarce i wklej nowy, " +
            "albo podaj username/password w config.json, by monitor odświeżał token sam.",
        );
      }
      return this.accessToken;
    }
    throw new Error(
      "Brak danych logowania. Uzupełnij auth.username + auth.password lub auth.accessToken w config.json.",
    );
  }
}

const norm = (s) =>
  String(s)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

async function cmdListWords(filter) {
  const data = await listWordCenters();
  const q = filter ? norm(filter) : null;
  const rows = data.words
    .filter((w) => !q || norm(w.name).includes(q) || norm(w.address || "").includes(q))
    .map((w) => ({ id: w.id, nazwa: w.name, adres: w.address }));
  if (rows.length === 0) {
    console.log("Brak ośrodków pasujących do:", filter);
    return;
  }
  for (const r of rows) console.log(`  ${String(r.id).padStart(4)}  ${r.nazwa}  —  ${r.adres}`);
  console.log(`\nRazem: ${rows.length}. Użyj liczby z lewej jako "wordId" w config.json.`);
}

// Filtr typu egzaminu: "practice" (praktyczny), "theory" (teoretyczny) lub "any".
// Slot "teoria+praktyka" liczy się do obu.
function matchesExamType(slot, examType) {
  if (!examType || examType === "any") return true;
  const k = slot.kinds;
  if (examType === "practice") return k.includes("praktyczny") || k.includes("teoria+praktyka");
  if (examType === "theory") return k.includes("teoretyczny") || k.includes("teoria+praktyka");
  return true;
}

function withinPreferredRange(slot, poll) {
  if (!poll.preferredFrom && !poll.preferredTo) return true;
  const d = new Date(slot.day);
  if (poll.preferredFrom && d < new Date(poll.preferredFrom)) return false;
  if (poll.preferredTo && d > new Date(poll.preferredTo + "T23:59:59")) return false;
  return true;
}

function slotKey(wordId, slot) {
  return `${wordId}|${slot.category}|${slot.day}|${slot.time}`;
}

function bookingUrl() {
  return "https://info-car.pl/new/prawo-jazdy/zapisz-sie-na-egzamin-na-prawo-jazdy";
}

function formatSlot(wordName, slot) {
  const d = new Date(slot.day);
  const dayStr = d.toLocaleDateString("pl-PL", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const time = slot.time ? ` ${String(slot.time).slice(0, 5)}` : "";
  const places = slot.places != null ? ` (miejsc: ${slot.places})` : "";
  return `${dayStr}${time} — ${slot.kinds.join(", ")}${places} @ ${wordName}`;
}

async function checkOnce(config, session, seen, notify) {
  const centers = await listWordCenters();
  const nameById = new Map(centers.words.map((w) => [String(w.id), w.name]));
  const poll = config.poll;
  const found = [];

  for (const wordId of poll.words) {
    let schedule;
    try {
      const token = await session.ensureToken();
      schedule = await getExamSchedule(token, {
        category: poll.category,
        wordId,
        daysAhead: poll.daysAhead || 60,
      });
    } catch (e) {
      if (e.code === "AUTH") {
        // Token padł / niezautoryzowany — odśwież i spróbuj raz jeszcze.
        try {
          const token = await session.ensureToken(true);
          schedule = await getExamSchedule(token, {
            category: poll.category,
            wordId,
            daysAhead: poll.daysAhead || 60,
          });
        } catch (e2) {
          console.error(
            `[word ${wordId}] Nie udało się pobrać po odświeżeniu tokenu: ${e2.message}\n` +
              "   Sprawdź dane logowania oraz czy wordId i kategoria są poprawne.",
          );
          continue;
        }
      } else {
        console.error(`[word ${wordId}] ${e.message}`);
        continue;
      }
    }

    const slots = extractFreeSlots(schedule, poll.category)
      .filter((s) => matchesExamType(s, poll.examType))
      .filter((s) => withinPreferredRange(s, poll));
    const wordName = nameById.get(String(wordId)) || `WORD ${wordId}`;
    for (const slot of slots) {
      const key = slotKey(wordId, slot);
      const isNew = !seen.has(key);
      found.push({ slot, wordName, isNew });
      if (isNew) seen.add(key);
    }
  }

  const fresh = found.filter((f) => f.isNew);
  const stamp = new Date().toLocaleString("pl-PL");
  if (found.length === 0) {
    console.log(`[${stamp}] Brak wolnych terminów w zadanym oknie.`);
  } else {
    console.log(`[${stamp}] Wolne terminy: ${found.length} (nowych: ${fresh.length})`);
    for (const f of found) console.log("   •", formatSlot(f.wordName, f.slot));
  }

  if (notify && fresh.length > 0) {
    const lines = fresh.map((f) => "• " + formatSlot(f.wordName, f.slot)).join("\n");
    await notifyAll(config.notify, {
      title: `Wolny termin egzaminu (${config.poll.category})!`,
      message: `Znaleziono ${fresh.length} nowy(ch) termin(ów):\n${lines}\n\nZarezerwuj szybko w info-car.`,
      url: bookingUrl(),
    });
  }
  return fresh.length;
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);

  if (cmd === "list-words") {
    await cmdListWords(arg);
    return;
  }

  const config = loadConfig();
  if (!config.poll?.words?.length) {
    console.error('Uzupełnij "poll.words" (lista wordId) w config.json. Znajdź je: node monitor.mjs list-words');
    process.exit(1);
  }
  const session = new Session(config);
  const seen = new Set();

  if (cmd === "check" || !cmd) {
    await checkOnce(config, session, seen, false);
    return;
  }

  if (cmd === "watch") {
    const intervalMs = Math.max(30, config.poll.intervalSeconds || 120) * 1000;
    console.log(
      `Monitoruję kategorię ${config.poll.category}, WORD-y [${config.poll.words.join(", ")}], ` +
        `co ${intervalMs / 1000}s. Ctrl+C aby zatrzymać.`,
    );
    // Pierwsze przejście "zaznajamia" (bez powiadomień o istniejących terminach),
    // żeby nie zasypać powiadomieniami o tym, co już było wolne przy starcie.
    if (config.notify?.notifyExistingOnStart === true) {
      await checkOnce(config, session, seen, true);
    } else {
      await checkOnce(config, session, seen, false);
    }
    // eslint-disable-next-line no-constant-condition
    while (true) {
      await sleep(intervalMs);
      try {
        await checkOnce(config, session, seen, true);
      } catch (e) {
        console.error("[watch] błąd cyklu:", e.message);
      }
    }
  }

  console.error(`Nieznana komenda: ${cmd}. Dostępne: list-words | check | watch`);
  process.exit(1);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

main().catch((e) => {
  console.error("Błąd:", e.message);
  process.exit(1);
});
