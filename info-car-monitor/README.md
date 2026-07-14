# Monitor terminów egzaminu – info-car.pl

Narzędzie, które **pilnuje wolnych terminów egzaminu na prawo jazdy** w info-car.pl
i **powiadamia Cię na telefon**, gdy tylko pojawi się miejsce w wybranym WORD-zie
i przedziale dat. Działa podobnie do aplikacji typu „Złap Termin".

> **Ważne – co to robi, a czego nie robi.**
> To narzędzie **tylko monitoruje i powiadamia**. Samej rezerwacji i płatności
> dokonujesz ręcznie w info-car (link do zapisu przychodzi w powiadomieniu) –
> celowo, bo rezerwacja wiąże się z opłatą i zajęciem terminu. Nie obchodzi żadnych
> zabezpieczeń: korzysta z tych samych publicznych zapytań co oficjalna strona i
> działa w ramach Twojej własnej, normalnie zalogowanej sesji.

## Wymagania

- Node.js **19+** (sprawdź: `node -v`). Brak jakichkolwiek zewnętrznych zależności.
- Konto w info-car.pl (logujesz się jak zwykle, także **mObywatelem / Profilem Zaufanym**).

## Szybki start

```bash
cd info-car-monitor
cp config.example.json config.json
# 1) znajdź numer swojego ośrodka WORD:
node monitor.mjs list-words katowice
# 2) uzupełnij config.json (patrz niżej), a potem:
node monitor.mjs check      # jednorazowe sprawdzenie
node monitor.mjs watch      # ciągłe monitorowanie + powiadomienia
```

## Logowanie

Wybierz **jeden** sposób w sekcji `auth` w `config.json`:

### A) mObywatel / Profil Zaufany → wklej ciasteczko (zalecane)

Skoro logujesz się mObywatelem, **login i hasło nie zadziałają** (Twoje konto nie ma
lokalnego hasła). Zamiast tego:

1. Zaloguj się normalnie na https://info-car.pl (mObywatelem).
2. Otwórz narzędzia deweloperskie w przeglądarce: `F12` → zakładka **Network** (Sieć).
3. Odśwież stronę, kliknij dowolne żądanie do `info-car.pl`, sekcja **Request Headers**.
4. Skopiuj **całą** wartość nagłówka `Cookie` (długi ciąg `nazwa=wartosc; nazwa2=...`).
5. Wklej do `auth.cookie` w `config.json`.

Monitor będzie sam odnawiał token tak długo, jak żyje Twoja sesja. Gdy sesja wygaśnie,
dostaniesz komunikat – wystarczy zalogować się ponownie i wkleić świeże ciasteczko.

### B) Wklejony token (prostsze, ale krótko żyje)

W `Network` znajdź żądanie do `/api/word/...`, w **Request Headers** skopiuj wartość
nagłówka `Authorization: Bearer <token>` (bez słowa `Bearer`) i wklej do `auth.accessToken`.
Token żyje krótko (kilka–kilkanaście minut) i **nie odnawia się sam** – nadaje się do
jednorazowego `check`, nie do długiego `watch`.

### C) Login i hasło (tylko konta z lokalnym hasłem info-car)

Jeśli masz zwykłe konto z hasłem (nie mObywatel), wpisz `auth.username` i `auth.password`.
Monitor sam się loguje i odnawia token.

## Co monitorować – sekcja `poll`

| Pole | Znaczenie |
|------|-----------|
| `category` | Kategoria prawa jazdy, np. `"B"`, `"A"`. |
| `examType` | `"practice"` (tylko praktyczny), `"theory"` (tylko teoretyczny) lub `"any"` (wszystko). |
| `words` | Lista numerów WORD (z `list-words`), np. `[25, 26]`. |
| `daysAhead` | Jak daleko w przód sprawdzać (dni). |
| `preferredFrom` / `preferredTo` | Opcjonalnie zawęź do przedziału, np. `"2026-08-01"` … `"2026-08-31"`. `null` = bez ograniczenia. |
| `intervalSeconds` | Co ile sekund sprawdzać w trybie `watch` (min. 30, rozsądnie 60–180). |

## Powiadomienia – sekcja `notify`

Skonfiguruj co najmniej jeden kanał (można kilka naraz):

- **ntfy (push na telefon, za darmo, bez konta) – zalecane:**
  1. Zainstaluj apkę **ntfy** (Google Play / App Store).
  2. Wymyśl własny, trudny do odgadnięcia temat, np. `egzamin-b-katowice-8fk3z`.
  3. Wpisz go w `notify.ntfyTopic` i **zasubskrybuj** ten sam temat w apce.
  Gdy pojawi się termin, dostaniesz push z linkiem do zapisu.
- **Telegram:** utwórz bota u `@BotFather`, wpisz `botToken` i swój `chatId`.
- **webhook:** dowolny URL, na który wyślemy `POST` z JSON-em (`title`, `message`, `url`).

Jeśli nie ustawisz żadnego kanału, wolne terminy wypisują się tylko na konsolę.

`notifyExistingOnStart` (domyślnie `false`): przy `false` pierwsze sprawdzenie tylko
„zapamiętuje" obecne terminy i **nie** wysyła o nich powiadomień – dostajesz sygnał
dopiero o **nowych** terminach. Ustaw `true`, jeśli chcesz od razu wiedzieć, co jest wolne teraz.

## Na telefonie (Android / Termux)

Na Androidzie da się uruchomić monitor przez **Termux**:

1. Zainstaluj **Termux** z [F-Droid](https://f-droid.org/packages/com.termux/) (wersja z Google Play jest przestarzała).
2. W Termuksie: `pkg update && pkg install nodejs git`
3. `git clone <adres-repo> && cd Movies && git checkout claude/appointment-booking-scraper-fx4atj && cd info-car-monitor`
4. `cp config.example.json config.json` i uzupełnij (edytor: `nano config.json`).
5. `node monitor.mjs watch`
6. Żeby Android nie ubił procesu w tle, przytrzymaj wake-lock: w powiadomieniu Termuxa
   wybierz **Acquire wakelock** i wyłącz optymalizację baterii dla Termuxa.

**Skąd wziąć ciasteczko na telefonie:** ciasteczko sesji jest `HttpOnly`, więc nie odczytasz
go zwykłą przeglądarką. Użyj **Kiwi Browser** (Android, ma narzędzia deweloperskie jak na
desktopie): zaloguj się na info-car mObywatelem → menu → *Narzędzia programisty* → zakładka
**Network** → kliknij żądanie do `info-car.pl` → skopiuj nagłówek `Cookie`.

> Uwaga: telefon bywa zawodny do długiego monitorowania (system usypia aplikacje, bateria).
> Pewniejsze jest uruchomienie na komputerze/serwerze — **push i tak przychodzi na telefon**
> przez ntfy, więc alert dostajesz na telefonie niezależnie od tego, gdzie chodzi monitor.

## Ciągłe działanie

`watch` działa dopóki go nie przerwiesz (`Ctrl+C`). Na serwerze/RaspberryPi uruchom np.
przez `nohup`, `screen`/`tmux`, `pm2` albo usługę `systemd`, żeby chodził w tle.

## Uwaga

`config.json` zawiera Twoje dane logowania/ciasteczko – **nie commituj go**.
Jest już wpisany do `.gitignore`.
