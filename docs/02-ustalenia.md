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

### Runda 6 (2026-11-28) – zakres M1

| # | Temat | Decyzja |
|---|---|---|
| D33 | Zakres M1 | M1 robi dokładnie to, co mówi jego wiersz w sekcji 16 specyfikacji, i nic ponad to. Wynik to summary comment i inline comments. Do M5 przechodzą: sugestie zmian (weryfikacja sprawdza też `replacement`), filtry `minSeverity` / `minConfidence`, limit `maxInlineComments`, cennik i koszt. Wyjątek konieczny do publikacji: znalezisko z liniami w hunku idzie jako inline comment, poza hunkiem do summary comment, a znalezisko w pliku spoza diffa odpada (GitHub odrzuca całe review z jednym złym komentarzem). D23 obowiązuje od M1 przez prompt: model dostaje prośbę tylko o `critical`, `major` i `minor`, a filtr w kodzie dochodzi w M5. |
| D34 | `.crex.yaml` w M1 | Czytany przez API z `baseSha`, nigdy z checkoutu. Schemat tylko dla kluczy używanych w M1: `version`, `language`, `review.focus`, `review.ignore` (z domyślną listą), `review.paths[].instructions`, `triggers.skipDrafts`, `triggers.skipAuthors`. Nieznany klucz daje ostrzeżenie w logu, nie błąd. Bez bloku `<!-- crex ... -->` z opisu PR (M4). |
| D35 | Tryby `crex review` w M1 | Automatyczne wykrycie tylko GitHub Actions (w tym GHES przez `GITHUB_API_URL`). Tryb lokalny: `crex review --repo owner/name --pr N`. `--dry-run` wypisuje podsumowanie i znaleziska, także odrzucone z powodem, zamiast publikować. Gitea/Forgejo Actions w M3. |
| D36 | Token i forki w trybie CI | Domyślnie `GITHUB_TOKEN`, `CREX_VCS_TOKEN` go nadpisuje. Uprawnienia: `contents: read`, `pull-requests: write`. PR z forka: komunikat w logu i kod 0. `pull_request_target` nie jest wspierany, bo uruchamia obcy kod z tokenem do zapisu. Review PR-ów z forków działa w trybie serwera (M2). |
| D37 | Publikacja na GitHubie | Inline comments jako jedno review z `event: COMMENT`; CRex nigdy nie wysyła `APPROVE` ani `REQUEST_CHANGES`. Summary comment ze znacznikiem `<!-- crex:summary -->`, odnajdywany po znaczniku i autorze, edytowany przy kolejnych przebiegach. W trybie CI bez commit statusu, statusem jest job. Kody wyjścia: `0` udany albo pominięty, `1` błąd, `2` złe użycie CLI. Przy błędzie nic nie trafia do PR. Stopka w M1: model i tokeny, bez kosztu i bez linii `Config:`. |
| D38 | Duże PR-y | Okno kontekstu z wbudowanego katalogu modeli (plik JSON, w M5 dochodzi do niego cennik), nadpisanie przez `CREX_AI_CONTEXT_WINDOW`, dla nieznanego modelu 32k. Każde wywołanie review zwraca znaleziska i podsumowanie swojej grupy plików; przy kilku grupach jedno wywołanie roli `summary` skleja je w 2–5 zdań. Pliki bez `patch` z API odpadają i są wymienione w summary comment jako niesprawdzone. Pełna treść pliku z numerami linii, a plik większy od grupy dostaje tylko hunki z kontekstem. |
| D39 | Model w M1 | Jeden model dla wszystkich ról. Klucz tylko z `CREX_AI_API_KEY`, bez domyślnych zmiennych dostawców (`OPENAI_API_KEY` itd.). Structured output domyślnie przez JSON Schema; `CREX_AI_STRUCTURED_OUTPUT=prompt` przełącza na opis JSON w prompcie. W obu trybach walidacja zod i jedna próba naprawy. Bez automatycznego wykrywania wsparcia dla schematu. |
| D40 | Klient GitHuba | Octokit z pluginami throttling i retry, zamknięty w adapterze; typy Octokitu nie wychodzą poza `packages/vcs`. Testy kontraktowe na msw. |
| D41 | Dystrybucja w M1 | Bez publikowania obrazu. Repo jest publiczne i nie ma licencji (D29), więc obraz w rejestrze nie dawałby nikomu prawa do użycia. Dogfooding buduje CLI ze źródeł. |
| D42 | Słownik | `GLOSSARY.md` po angielsku w katalogu głównym. "Review run" to przebieg CRex, "Publication" to wszystko, co przebieg wysyła do VCS, "Summary comment" i "Inline comment" to dwa rodzaje komentarzy. Gołe "review" tylko jako nazwa komendy i obiektów providera. Port: `publish(pr, publication)` zamiast `publishReview(pr, review)`. |
| D43 | Wyzwalacze w przykładowym workflow | W M1 tylko `opened`, `reopened` i `ready_for_review`. `synchronize` wraca w M5 razem z review przyrostowym i deduplikacją, bo do tego czasu każdy push dokładałby duplikaty komentarzy. |
| D44 | Testy i dogfooding M1 | Testy automatyczne bez prawdziwych modeli (`MockLanguageModel`, msw), CI projektu nie potrzebuje klucza AI. Dogfooding na `whit33y/crex`: `.github/workflows/crex-review.yml` buduje CLI ze źródeł, klucz Anthropic w sekrecie repo (dodaje go autor). Ollama sprawdzana ręcznie przez `--dry-run`, scenariusz w `docs/`. Znane ograniczenie: PR zmieniający CRex jest sprawdzany kodem CRex z tego samego PR. |

### Runda 7 (2026-11-29) – dogfooding bez kosztów

| # | Temat | Decyzja |
|---|---|---|
| D45 | Dostawca w dogfoodingu (zmienia D44) | Workflow `crex-review.yml` bierze dostawcę ze zmiennej repo `CREX_AI_PROVIDER`, domyślnie `anthropic`. Na czas testów repo używa darmowego planu Gemini: `CREX_AI_PROVIDER=google`, `CREX_AI_MODEL=gemini-2.5-flash`, darmowy klucz z Google AI Studio w sekrecie `CREX_AI_API_KEY`. Powrót do Anthropic to usunięcie obu zmiennych i podmiana sekretu, bez zmiany w workflow. GitHub Models odpada, bo wymaga uprawnienia `models: read` ponad te z D36. Na darmowym planie Google może używać promptów do ulepszania modeli; repo jest publiczne, więc to akceptowalne. |

### Runda 8 (2026-11-29) – zakres M2

| # | Temat | Decyzja |
|---|---|---|
| D46 | Model AI w M2 | Serwer bierze model z tych samych zmiennych co CLI (`CREX_AI_PROVIDER`, `CREX_AI_MODEL`, `CREX_AI_API_KEY`, `CREX_AI_BASE_URL`), jeden model dla wszystkich ról jak w D39. `AiConnection` i `ModelProfile` w M4. |
| D47 | Wyzwalacze w M2 | Tylko `pull_request` z akcjami `opened`, `reopened`, `ready_for_review` (jak D43). Bez `synchronize` i etykiet (M5) i bez komend (M8). Inne zdarzenia dostają `202` i zapis w `WebhookDelivery` z wynikiem `ignored`. Ponowny przebieg to zamknięcie i ponowne otwarcie PR. |
| D48 | Forki w trybie serwera | Serwer sprawdza PR-y z forków zawsze, bez nowego klucza w `.crex.yaml`. Sprawdzenie `isFork` znika z core, bo to ograniczenie trybu CI (D36), nie domeny. Tryb GitHub Actions w CLI już pomija forki sam (`apps/cli/src/github-actions.ts`); tryb lokalny `--repo --pr` zacznie je sprawdzać. Ryzyko kosztów w publicznych repo do M5 ogranicza zakres instalacji App i `triggers.skipAuthors`. |
| D49 | Check run w M2 | Serwer tworzy check run `crex/review` przez Checks API: `in_progress` na starcie, potem `success` po publikacji, `skipped` dla pominiętego przebiegu, `failure` z komunikatem błędu w treści check runa. App dostaje `checks: write`. Gate (M5) zmieni tylko regułę wyboru wyniku. |
| D50 | Historia przebiegów w M2 | Schemat dostaje `Repository`, `PullRequest`, `ReviewRun`, `Finding` (ze statusem miejsca: inline comment, summary comment, odrzucone z powodem), `LlmCall`, `WebhookDelivery`. Bez `AiConnection`, `EncryptedSecret`, `User`. Bez HTTP API do historii do M4, bo bez logowania wystawiałoby kod i znaleziska. W M2 historię czyta się SQL-em i z logów. |
| D51 | Kolejka w M2 | Jedna kolejka pg-boss `review-run`. Zadanie powstaje po zapisie `WebhookDelivery`; powtórzony `deliveryId` kończy się `202` bez zadania. `singletonKey` z (PR, `headSha`, trigger). Bez ponowień całego przebiegu (`retryLimit: 0`), bo ponowienie po częściowej publikacji zdublowałoby inline comments; chwilowe błędy HTTP łapie retry w Octokit i AI SDK. Limit czasu przebiegu 15 minut, `CREX_WORKER_CONCURRENCY` domyślnie 2. Po restarcie worker oznacza przebiegi wiszące w `running` jako `failed` ("worker stopped") i zamyka ich check run. |
| D52 | Role procesu | `CREX_ROLE=api|worker|all` (S3) wchodzi w M2, domyślnie `all`. |
| D53 | Testy M2 | Testy integracyjne webhook → kolejka → przebieg → publikacja na prawdziwym Postgresie z testcontainers, msw dla API GitHuba, `MockLanguageModel`, podpisane fixture'y webhooków. Uruchamiane w CI projektu. |
| D54 | GitHub App w M2 | Admin rejestruje App ręcznie według listy uprawnień w dokumentacji i podaje ją w zmiennych `CREX_GITHUB_APP_ID`, `CREX_GITHUB_APP_PRIVATE_KEY`, `CREX_GITHUB_WEBHOOK_SECRET` (plus `CREX_GITHUB_API_URL` dla GHES). W M2 nie ma tabeli `VcsConnection` ani manifest flow. Manifest flow (S4) wchodzi w M4 razem z logowaniem, bo strona bez logowania pozwoliłaby obcej osobie podpiąć własną App. Połączenie z env zostaje w M4 jako połączenie z sekretami `env:NAME` (D10). |
| D55 | Zakres repozytoriów w M2 | O tym, które repozytoria CRex sprawdza, decyduje instalacja App na GitHubie. CRex nie ma własnej listy. Wiersz `Repository` powstaje przy pierwszym webhooku z repo; zdarzeń `installation*` nie obsługujemy. Przełącznik `enabled` w UI dochodzi w M4. |
| D56 | Webhooki w trakcie budowy M2 | Dogfooding przez smee.io: GitHub wysyła webhooki na kanał smee, `smee-client` przekazuje je na lokalny serwer z docker compose. Podpis zostaje, CRex sprawdza go normalnie. Stałe miejsce dla serwera zostaje otwarte. |
| D57 | Workflow z M1 po uruchomieniu App | Po instalacji App na `whit33y/crex` workflow `crex-review.yml` traci automatyczne wyzwalacze i zostaje tylko `workflow_dispatch` z numerem PR (tryb lokalny `--repo --pr`). Inaczej każdy PR dostałby dwa summary comments, bo marker jest szukany po autorze, a autorzy są różni. |
| D58 | Identyfikator połączenia | Połączenie z env ma stały identyfikator `github`. Adres webhooka to `/webhooks/github` (spec 9), a `Repository.connectionId` to tekst `github`, bez klucza obcego. Od M4 identyfikatory połączeń to krótkie nazwy wybierane przez admina, nie UUID; połączenie z env staje się wierszem o id `github`, więc adres w ustawieniach App się nie zmienia. |
| D59 | Status check i gate | Nowy termin w słowniku: status check, czyli wynik, który CRex ustawia na commicie po każdym review run (check run na GitHubie, commit status u providerów bez Checks API). Gate to odtąd ustawienie, przy którym status check kończy się porażką, gdy znalezisko osiąga próg. Wyniki: `success`, `skipped`, `failure` przy błędzie, a od M5 także `failure` przy niespełnionym gate. `neutral` wypada ze spec 6.1. Przy włączonym gate i wymaganym statusie awaria modelu blokuje merge: gate, który przepuszcza przy awarii, przepuszcza też PR, którego nikt nie sprawdził. |
| D60 | Miejsce i powód znaleziska | `Finding` w bazie ma dwa pola zamiast jednego `status` ze spec 8: `placement` (`inline_comment`, `summary_comment`, `dropped`) i `reason`, czyli dlaczego znalezisko nie jest inline comment. W M2: `outside_hunks`, `not_in_diff`, `ignored`. M5 dopisuje `over_limit`, `filtered_confidence`, `filtered_severity`, `filtered_verification`, `duplicate`. |
| D61 | Statusy review run | `queued`, `running`, `completed` (publikacja wysłana), `skipped` (filtr wyzwalacza, z powodem), `failed` (z błędem). `cancelled` dochodzi w M5 razem z `synchronize`. |
| D62 | Odnajdywanie summary comment | W obu trybach po markerze `<!-- crex:summary -->` i autorze, bez `PullRequest.summaryCommentId` i bez `existingId` w porcie. Serwer przy starcie wywołuje `GET /app` z JWT App, bierze `slug` i przekazuje adapterowi login `<slug>[bot]` przez opcję `login`. Token instalacji nie ma dostępu ani do `GET /user`, ani do `GET /app`. |
| D63 | Redeliver (zmienia D51) | GitHub przy ręcznym "Redeliver" wysyła ten sam `X-GitHub-Delivery`, a sam nieudanych dostaw nie ponawia. `deliveryId` w `WebhookDelivery` przestaje więc być unikalny, każda dostawa to osobny wiersz. Redeliver działa jak ręczne ponowienie przebiegu, obok zamknij-otwórz z D47. Przed równoległymi przebiegami chroni `singletonKey`. |
| D64 | Polityka kolejki (doprecyzowuje D51) | Kolejka `review-run` z polityką `exclusive` (jedno zadanie na klucz łącznie w `created`, `retry` i `active`; `send()` dla zajętego klucza zwraca `null`). `heartbeatSeconds: 30`, żeby zadanie padniętego workera wypadło po około półtorej minuty, a nie po `expireInSeconds`. pg-boss dostarcza zadanie co najmniej raz, więc `ReviewRun` trzyma id zadania, a handler kończy bez pracy, jeśli przebieg dla tego zadania już ruszył. Przebieg w `running`, którego zadanie w pg-boss jest `failed`, dostaje `failed` ("worker stopped") i zamknięty check run. |
| D65 | smee a podpis (doprecyzowuje D56) | `smee-client` składa JSON od nowa przez `JSON.stringify`, więc część dostaw (znaki spoza ASCII, escape'y; probot/smee-client#325) może nie przejść weryfikacji podpisu i dostać `401`. Akceptujemy to w trakcie budowy M2, weryfikacji nigdy nie wyłączamy. Plan awaryjny w docs: szybki tunel cloudflared (`cloudflared tunnel --url http://localhost:3000`), który przekazuje bajty bez zmian, ale przy każdym uruchomieniu daje nowy adres. |
| D66 | PAT w trybie serwera | M2 obsługuje tylko GitHub App. Check run może utworzyć tylko App, więc PAT w trybie serwera wchodzi najwcześniej w M4, ze status check jako commit status (z M3, potrzebny dla Gitei i Forgejo). |
| D67 | Specyfikacja po rundzie | Wiersz M2 w sekcji 16 spec odsyła do D46–D68, a sekcje 5.1, 6.1, 8, 9, 12 i 13 dostają zmiany z tej rundy. |
| D68 | Zatrzymanie serwera | `stop()` pg-boss z domyślnym czasem 30 s. Przebieg, który nie skończy się w tym czasie, dostaje `failed` ("worker stopped") i status check `failure`, jak w D64; ponowienie przez Redeliver (D63). `compose.yaml` dostaje `stop_grace_period: 40s`, żeby Docker nie zabił procesu przed pg-boss. Bez czekania do limitu przebiegu, bo każde wdrożenie wisiałoby do 15 minut. |
| D69 | CLI w GitHub Actions a komentarz App (uzupełnia D57) | CLI w trybie lokalnym (`--repo --pr`) uruchomione w GitHub Actions: gdy `GET /user` się nie uda, a `GITHUB_ACTIONS=true`, CLI przyjmuje login `github-actions[bot]`. Dzięki temu ręczny workflow nie edytuje summary comment App, tylko pisze własny. |
| D70 | Dodatki serwera M2 | Trzy dodatki z budowy M2 zostają: LISTEN/NOTIFY w pg-boss (`notify` w kolejce, `useListenNotify` w kliencie), żeby worker odbierał zadanie od razu, a polling został jako zapas; start odmawia, gdy kolejka `review-run` ma inną politykę niż `exclusive`, bo pg-boss nie zmienia polityki istniejącej kolejki; poprawnie podpisana dostawa z nieczytelnym ciałem dostaje `400` i linię logu, bez wiersza w bazie. |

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
