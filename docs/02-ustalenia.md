# CRex – ustalenia z fazy dyskusji

Dokument żywy: decyzje podjęte, otwarte pytania i backlog pomysłów.
Research rynku: [research/01-rynek-ai-code-review.md](research/01-rynek-ai-code-review.md).

## Decyzje

### Runda 1 (2026-11-28)

| # | Temat | Decyzja |
|---|---|---|
| D1 | Charakter projektu | Open source, self-hosted. Użytkownik stawia CRex na własnej infrastrukturze i w prosty sposób uruchamia code review. Pisane od zera, prywatna inicjatywa autora. Nazwa docelowa: **CRex**. |
| D2 | Providerzy VCS | Uniwersalnie: GitHub, GitLab, Bitbucket, Gitea, Forgejo, w wersjach cloud i self-hosted. |
| D3 | Providerzy AI | Wybór należy do użytkownika: klucze API różnych dostawców albo modele lokalne. |
| D4 | Wynik review | Podsumowanie, komentarze w liniach kodu, sugestie zmian, blokada merge (status check), szacowany koszt przebiegu. |
| D5 | Język | Aplikacja, UI i prompty bazowe po angielsku. Język komentarzy konfigurowalny. |
| D6 | Uczenie z feedbacku | Poza MVP (backlog). |
| D8 | Backend | Lekki stack TS. Hono zamiast NestJS. |

### Runda 2 (2026-11-28)

| # | Temat | Decyzja |
|---|---|---|
| D9 | Kontekst review | MVP: poziom 1 (diff + pełne zmienione pliki przez API providera). Poziom 2 (klon repo + agent z narzędziami tylko do odczytu, kod nigdy nie jest uruchamiany) jako opcja. Wspólny interfejs `ContextProvider`, poziom 3 (indeks / graf) później. |
| D10 | Konfiguracja | Model warstwowy przyjęty, szczegóły w sekcji *Konfiguracja*. |
| D11 | Nadpisania z PR | Przyjęte, szczegóły w sekcji *Nadpisania z PR*. |
| D12 | Koszt przebiegu | Liczony z tokenów zwróconych przez dostawcę × cennik edytowalny w UI (modele lokalne: 0 lub własna stawka). Pokazywany w stopce podsumowania. |
| D13 | Tryby uruchomienia | Oba w MVP z jednego obrazu Dockera: `crex serve` (API, webhooki, worker, UI) oraz `crex review` (jednorazowy przebieg w CI). |
| D14 | Kolejka | pg-boss na Postgresie, bez Redisa. |
| D15 | ORM | Prisma. |
| D16 | AI | Vercel AI SDK. |
| D17 | Kolejność providerów VCS | GitHub → Gitea (Forgejo przy okazji, osobne testy) → GitLab → później Bitbucket (Cloud i Data Center). |
| D18 | Tickety | Integracja z trackerem ma tryb ustawiany per repo / PR: `off` (nie czytaj), `context` (ticket tylko jako kontekst), `compliance` (kontekst + ocena, czy PR spełnia wymagania, tabela „wymaganie → spełnione / niespełnione / niejasne”). |
| D19 | Logowanie do UI | MVP: lokalne konta. OIDC / SSO w późniejszym etapie. |

### Runda 3 (2026-11-28)

| # | Temat | Decyzja |
|---|---|---|
| D20 | UI | Angular (SPA serwowane przez Hono). |
| D21 | Przebieg review | Przyjęty, opis w sekcji *Przebieg review*. |
| D22 | Weryfikacja znalezisk | Drugi przebieg weryfikujący znaleziska domyślnie włączony, z możliwością wyłączenia. |
| D23 | Ważność i blokada | Poziomy `critical / major / minor / nit`, domyślnie `nit` wyłączony. Blokada merge opcjonalna, domyślny próg `critical`. |
| D24 | Limit komentarzy | Ustawiany przez użytkownika, domyślnie 10 komentarzy w liniach kodu. Pozostałe znaleziska trafiają do podsumowania. |
| D25 | Kolejne przebiegi | Bez automatycznego rozwiązywania starych komentarzy. Użytkownik konfiguruje, co uruchamia kolejny przebieg: nowy commit (review przyrostowe od ostatnio sprawdzonego commita), odpowiedź w wątku komentarza (dyskusja z agentem o słuszności znaleziska), komenda. |
| D26 | Pakiety promptów | Wbudowane pakiety jako pliki Markdown w repo CRex (rozwijane przez społeczność). Własne pakiety w UI lub w `.crex/rules/`. Automatyczne czytanie `AGENTS.md`, `CLAUDE.md` i reguł Cursora (do wyłączenia). |
| D27 | Trackery w MVP | Jira oraz issues z GitHuba, Gitei i GitLaba. Redmine i Taiga później. Zapis zwrotny do trackera (komentarz z oceną wymagań) jako opcja, domyślnie wyłączona. |

### Runda 4 (2026-11-28)

| # | Temat | Decyzja |
|---|---|---|
| D28 | Dyskusja w wątku | Konfigurowalna: `off`, `mention` (tylko po `@crex`) albo `always` (każda odpowiedź). Konfigurowalny limit odpowiedzi agenta w jednym wątku. |
| D29 | Licencja | Wybór odłożony do momentu przed pierwszym publicznym wydaniem. |

Specyfikacja MVP i architektura: [03-specyfikacja-mvp.md](03-specyfikacja-mvp.md).

### Runda 5 (2026-11-28) – przegląd specyfikacji

| # | Temat | Decyzja |
|---|---|---|
| D30 | Propozycje S1–S10 | Wszystkie zaakceptowane: profile zamiast warstwy organizacji (zmienia D10), tryb CI bez bazy, jeden proces z rolami `CREX_ROLE`, GitHub App + PAT, jeden aktualizowany komentarz podsumowania, komendy tylko od osób z `write`, gate jako status, start od CLI na GitHubie, osobne modele dla ról, Node.js 24 LTS. |
| D31 | AI SDK od M1 | Vercel AI SDK jest jedyną drogą do modeli od pierwszego etapu. Wszyscy dostawcy z zakresu MVP (OpenAI, Anthropic, Gemini, Azure OpenAI, zgodni z API OpenAI, Ollama) dostępni już w M1. |
| D32 | Wersja Node.js | Node.js 26 LTS (Lithium) zamiast 24: `.nvmrc`, `engines`, obraz `node:26-alpine`, `@types/node` 26, target bundla CLI. Akcje CI podbite przy okazji (checkout v7, setup-node v7, pnpm/action-setup v6). |

## Konfiguracja (D10)

Rozdzielenie **sekretów** od **ustawień**.

Sekrety (klucze AI, tokeny VCS i trackerów):
- nigdy w repozytorium,
- w bazie szyfrowane (AES-256-GCM) kluczem głównym z env `CREX_MASTER_KEY`, albo jako referencja do zmiennej środowiskowej (`env:OPENAI_API_KEY`),
- UI pozwala ustawić lub podmienić sekret, ale nigdy go nie wyświetla.

Ustawienia, scalane od ogółu do szczegółu:
1. domyślne instancji,
2. profil (UI, opcjonalny; zastąpił warstwę organizacji, D30),
3. repozytorium (UI),
4. plik `.crex.yaml` w repo, **czytany z gałęzi docelowej (base), nie z gałęzi PR**,
5. nadpisania z konkretnego PR.

Polityki blokowane przez admina (`locked`): niższe warstwy nie mogą ich osłabić.
UI pokazuje „efektywną konfigurację” i źródło każdej wartości. Skrót trafia do stopki podsumowania.
Do rozważenia: tryb wyłącznie z plików (GitOps), bez edycji w UI.

## Nadpisania z PR (D11)

- Ukryty blok w opisie PR:
  ```
  <!-- crex
  focus: [security, performance]
  ignore: ["docs/**"]
  tickets: compliance
  notes: "Refactor of auth middleware, check session handling"
  -->
  ```
- Etykiety (`crex:skip`, `crex:security`, …).
- Komendy w komentarzu: `/crex review`, `/crex review --focus security`.
- Klucz zadania wykrywany z nazwy brancha, tytułu i opisu PR (wzorzec konfigurowalny).
- Nadpisania mogą zawężać lub rozszerzać fokus, ale nie mogą wyłączyć polityk `locked`.

## Przebieg review (D21)

1. **Wyzwalacz:** webhook, CI, komenda w komentarzu albo odpowiedź w wątku (D25). Tworzy zadanie w kolejce.
2. **Konfiguracja:** scalenie warstw w efektywną konfigurację.
3. **Kontekst:** diff, zmienione pliki, ticket zależnie od trybu (D18). Opcjonalnie poziom 2 (D9).
4. **Wykrywanie technologii:** z plików projektu (`package.json`, `pom.xml`, `go.mod`, `*.csproj`, …). Wybór pakietów promptów (D26) tylko dla technologii, których dotyczą zmienione pliki.
5. **Review:** model zwraca znaleziska w ustalonym formacie: plik, linia, ważność, kategoria, opis, sugestia, pewność. Duże PR-y dzielone na grupy plików, zależnie od okna kontekstu modelu.
6. **Weryfikacja (D22):** sprawdzenie każdego znaleziska na kodzie (prawdziwe? w zakresie PR?), odrzucenie niskiej pewności, deduplikacja, limit (D24).
7. **Publikacja:** podsumowanie, komentarze w liniach, sugestie, status check (D23), koszt (D12).

### Dyskusja w wątku (D25)
- Ktoś odpowiada pod komentarzem CRex, a agent odpowiada w tym samym wątku: broni znaleziska z uzasadnieniem albo przyznaje, że się mylił.
- Agent nie rozwiązuje wątków sam.
- Do ustalenia w specyfikacji: czy reaguje na każdą odpowiedź, czy tylko na wzmiankę (`@crex`), oraz limit odpowiedzi w wątku jako ochrona przed pętlą i kosztami.

## Bezpieczeństwo (zasady od początku)

- Treść PR, ticketów i komentarzy to **dane, nie instrukcje**: ochrona przed prompt injection w promptach i w uprawnieniach.
- Tokeny VCS z minimalnym zakresem uprawnień.
- Weryfikacja podpisów webhooków dla każdego providera.
- Poziom 2 kontekstu tylko odczytuje kod, nigdy go nie uruchamia.

## Stack (stan po rundzie 2)

| Warstwa | Wybór | Status |
|---|---|---|
| HTTP / API | Hono + zod | przyjęte |
| Kolejka | pg-boss | przyjęte |
| Baza / ORM | PostgreSQL + Prisma | przyjęte |
| AI | Vercel AI SDK | przyjęte |
| UI | Angular (SPA serwowane przez Hono) | przyjęte |
| Monorepo | pnpm workspaces | propozycja |
| Deploy | docker compose (app + postgres), później Helm | propozycja |

## Otwarte pytania

- **O2. Licencja OSS:** MIT / Apache-2.0 (pełna swoboda) czy AGPL (chroni przed zamkniętymi forkami jako SaaS)? Wybór później, przed pierwszym publicznym wydaniem (D29).
- Pytania do przeglądu specyfikacji: sekcja 15 w [03-specyfikacja-mvp.md](03-specyfikacja-mvp.md).

## Backlog (poza MVP)

- Uczenie się z feedbacku (👍/👎, odpowiedzi w wątkach), preferencje zespołu per organizacja.
- Poziom 3 kontekstu: indeks / graf kodu.
- Autofix: PR z poprawkami.
- Dashboard metryk: odsetek zaakceptowanych komentarzy, koszty per repo.
- OIDC / SSO.
- Bitbucket Cloud i Data Center.
- Tryb konfiguracji wyłącznie z plików (GitOps).
