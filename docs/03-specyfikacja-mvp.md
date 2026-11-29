# CRex – specyfikacja MVP i architektura (wersja do przeglądu)

Status: **zaakceptowana**, 2026-11-28.
Opiera się na decyzjach D1–D31 z [02-ustalenia.md](02-ustalenia.md). Elementy oznaczone **[S1]**, **[S2]** itd. były propozycjami tego dokumentu; wszystkie zostały zaakceptowane (sekcja 15, decyzja D30).

Nazwy w kodzie, konfiguracji i API są po angielsku (D5). Publiczna dokumentacja projektu również będzie po angielsku; ten dokument jest roboczy.

---

## 1. Cel MVP

Zespół stawia CRex u siebie (`docker compose up`), podłącza swojego providera Git i dowolny model AI, a CRex automatycznie robi review pull requestów: pisze podsumowanie, komentarze w liniach kodu i sugestie zmian, ustawia status (opcjonalnie blokujący) i pokazuje koszt przebiegu. To samo review da się uruchomić jako krok w CI, bez serwera.

**Kryterium sukcesu MVP:** zespół autora używa CRex na swoich repozytoriach w Gitei, a komentarze są na tyle trafne, że nikt nie chce go wyłączyć. Mierzymy to odsetkiem komentarzy, które nie zostały odrzucone (patrz 14.3).

## 2. Zakres

### 2.1 W MVP

| Obszar | Zakres |
|---|---|
| VCS | GitHub (github.com i Enterprise Server), Gitea, Forgejo, GitLab (gitlab.com i self-managed) – w tej kolejności (D17) |
| AI | Przez Vercel AI SDK, wszyscy dostawcy już od M1: OpenAI, Anthropic, Google Gemini, Azure OpenAI, dowolny serwer zgodny z API OpenAI (Ollama, LM Studio, vLLM, LiteLLM, OpenRouter), Ollama natywnie |
| Trackery | Jira (Cloud i Data Center), issues z GitHuba, Gitei/Forgejo i GitLaba (D27) |
| Kontekst | Poziom 1 (API), poziom 2 opcjonalnie (workspace) (D9) |
| Wyzwalacze | Otwarcie/ponowne otwarcie PR, nowe commity, wyjście z draftu, etykieta, komenda w komentarzu, odpowiedź w wątku (D25, D28), ręcznie z UI, tryb CI (D13) |
| Wynik | Podsumowanie, komentarze w liniach, sugestie, status check, koszt (D4, D12, D23) |
| Konfiguracja | Warstwy + `.crex.yaml` + nadpisania z PR + polityki zablokowane (D10, D11) |
| UI | Lokalne konta (D19), połączenia, repozytoria, edytor konfiguracji, historia przebiegów, cennik modeli |
| Wdrożenie | Jeden obraz Dockera + PostgreSQL, docker compose |

### 2.2 Poza MVP
Uczenie z feedbacku (ale dane zbieramy już w MVP, patrz 8), poziom 3 kontekstu, autofix, dashboard metryk, OIDC/SSO, Bitbucket, Redmine, Taiga, AWS Bedrock i Vertex AI, budżety miesięczne, tryb GitOps bez UI, raportowanie przebiegów CI do serwera, Helm chart.

## 3. Słownik

Wersja obowiązująca, po angielsku: [GLOSSARY.md](../GLOSSARY.md) (D42). Tabela poniżej to stan z akceptacji spec.

| Termin | Znaczenie |
|---|---|
| **Instance** | Jedna instalacja CRex. |
| **Connection** | Skonfigurowane połączenie z zewnętrznym systemem: `VcsConnection`, `AiConnection`, `TrackerConnection`. Trzyma adres i referencję do sekretu. |
| **Model alias** | Nazwana konfiguracja modelu w ramach `AiConnection`, np. `fast-local` → Ollama `qwen3-coder`. Konfiguracja review odwołuje się do aliasów, nigdy do kluczy. |
| **Profile** | Nazwany, wielokrotnego użytku zestaw ustawień przypisywany do repozytoriów, np. `backend-strict`. [S1] |
| **Repository** | Repozytorium z VCS włączone w CRex. |
| **Effective config** | Konfiguracja po scaleniu wszystkich warstw dla danego przebiegu, z informacją o źródle każdej wartości. |
| **Review run** | Jeden przebieg review dla konkretnego PR i commita. |
| **Finding** | Pojedyncze znalezisko modelu: plik, linie, ważność, kategoria, opis, sugestia, pewność. |
| **Focus area** | Obszar, na który review kładzie nacisk (security, bugs, performance, …) z wagą. |
| **Prompt pack** | Plik Markdown z wytycznymi dla konkretnej technologii lub obszaru. |
| **Gate** | Status check, który może blokować merge. |
| **Thread** | Wątek dyskusji pod komentarzem CRex w PR. |

## 4. Architektura

### 4.1 Widok ogólny

```mermaid
flowchart LR
  subgraph VCS["Providerzy VCS"]
    GH[GitHub]; GT[Gitea / Forgejo]; GL[GitLab]
  end
  subgraph CREX["CRex (jeden obraz Dockera)"]
    WH[Webhooks] --> Q[(pg-boss queue)]
    API[REST API] --> Q
    W[Worker] --> Q
    W --> CORE[core: review pipeline]
    UI[Angular SPA] --> API
  end
  CI[CI job: crex review] --> CORE2[core: review pipeline]
  VCS -- webhook --> WH
  CORE -- API --> VCS
  CORE2 -- API --> VCS
  CORE --> AI[Dostawcy AI / modele lokalne]
  CORE --> TR[Trackery]
  CREX --- DB[(PostgreSQL)]
```

Zasady:
- **`core` nie wie nic o HTTP, bazie ani kolejce.** Dostaje interfejsy (porty) i dane, zwraca wynik. Dzięki temu ten sam pipeline działa w serwerze i w CLI.
- **Adaptery** (VCS, AI, trackery, kontekst) implementują porty. Społeczność może dopisać nowego providera, nie dotykając `core`.
- **Tylko deterministyczny kod publikuje wyniki.** Model zwraca dane (znaleziska), a nie wykonuje akcji. Najgorszy skutek udanego prompt injection to zły komentarz, nie akcja w repozytorium (patrz 11).

### 4.2 Procesy [S3]
Domyślnie jeden proces (`crex serve`) uruchamia API, webhooki i worker. Zmienna `CREX_ROLE=api|worker|all` pozwala rozdzielić role na osobne kontenery przy większym ruchu. Kolejka w Postgresie (D14) sprawia, że skalowanie workerów to dodanie kontenera.

### 4.3 Tryb CI [S2]
`crex review` działa **bez bazy danych**: konfiguracja z `.crex.yaml` i zmiennych środowiskowych, wynik publikowany bezpośrednio do PR. Wykrywa środowisko CI (GitHub Actions, GitLab CI, Gitea/Forgejo Actions) i z niego bierze numer PR, SHA i token. Kod wyjścia ≠ 0, gdy gate jest włączony i nie przechodzi, więc CI może blokować merge także w tym trybie.

### 4.4 Struktura monorepo

```
crex/
  apps/
    server/      Hono: REST API, webhooki, serwowanie SPA, worker
    web/         Angular SPA
    cli/         binarka `crex`: serve, review (CI), migrate, admin
  packages/
    core/        pipeline review, model domeny, porty (interfejsy)
    config/      schematy zod, scalanie warstw, parser .crex.yaml i bloku z PR
    prompts/     wbudowane prompt packi (Markdown), wykrywanie technologii, składanie promptów
    vcs/         VcsProvider + adaptery: github, gitea (też forgejo), gitlab
    ai/          wrapper na AI SDK: rejestr modeli, structured output z fallbackiem, liczenie kosztu
    trackers/    TrackerProvider + adaptery: jira, vcs-issues
    context/     ContextProvider: api (poziom 1), workspace (poziom 2)
    db/          schema Prisma, klient, repozytoria danych
  docs/
  docker/
```

Kierunek zależności: `apps/*` → adaptery → `core`. `core` nie importuje żadnego adaptera. Angular pobiera typy API przez klienta RPC Hono (`hc<AppType>`), więc frontend i backend współdzielą typy bez osobnego pakietu z DTO.

Środowisko uruchomieniowe: Node.js 26 LTS (D32, wcześniej 24), pnpm workspaces. [S10]

## 5. Porty (kluczowe interfejsy)

Szkice – sygnatury mogą się zmienić przy implementacji, ale granice modułów powinny zostać.

### 5.1 VcsProvider

```ts
interface VcsProvider {
  readonly kind: 'github' | 'gitea' | 'forgejo' | 'gitlab';
  readonly capabilities: VcsCapabilities;

  /** Weryfikuje podpis i zamienia payload na znormalizowane zdarzenie (lub null, gdy nas nie dotyczy). */
  parseWebhook(req: RawWebhookRequest): Promise<VcsEvent | null>;

  getPullRequest(pr: PrRef): Promise<PullRequest>;
  getDiff(pr: PrRef, range?: { fromSha: string; toSha: string }): Promise<FileDiff[]>;
  getFile(repo: RepoRef, path: string, sha: string): Promise<string | null>;
  getUserPermission(repo: RepoRef, login: string): Promise<'admin' | 'write' | 'read' | 'none'>;

  publish(pr: PrRef, publication: Publication): Promise<PublishedPublication>;   // D42
  upsertSummary(pr: PrRef, body: string): Promise<{ commentId: string }>;   // po markerze i autorze (D62)
  replyInThread(pr: PrRef, threadId: string, body: string): Promise<{ commentId: string }>;
  /** Status check: check run na GitHubie, commit status u providerów bez Checks API (D59). */
  setStatusCheck(repo: RepoRef, sha: string, status: StatusCheck): Promise<void>;

  /** Tylko dla poziomu 2 kontekstu. */
  getCloneSpec(repo: RepoRef): Promise<{ url: string; authHeader: string }>;
}

interface VcsCapabilities {
  suggestions: boolean;        // natywne bloki ```suggestion
  checkRuns: boolean;          // bogatsze Checks API (GitHub) vs zwykły commit status
  batchReview: boolean;        // wiele komentarzy jako jedno review
  resolvableThreads: boolean;
}

type VcsEvent =
  | { type: 'pr.opened' | 'pr.reopened' | 'pr.ready_for_review'; pr: PrRef; headSha: string; isDraft: boolean; author: string }
  | { type: 'pr.synchronized'; pr: PrRef; beforeSha: string; afterSha: string; forced: boolean }
  | { type: 'pr.labeled'; pr: PrRef; label: string }
  | { type: 'comment.created'; pr: PrRef; comment: { id: string; body: string; author: string; threadId?: string; inReplyToId?: string } };
```

Gdy provider nie wspiera natywnych sugestii, adapter renderuje sugestię jako zwykły blok `diff`. Różnice Gitea vs Forgejo (np. `issue_comment` dla komentarzy w PR, `synchronized`, brak `refs/pull/N/merge`) są ukryte w adapterze; Forgejo to wariant adaptera Gitei z własnym zestawem testów.

### 5.2 AI

```ts
type ModelRole = 'review' | 'verify' | 'discussion' | 'summary';

interface ModelProfile {
  alias: string;                 // np. 'claude-main', 'local-qwen'
  connectionId: string;
  modelId: string;
  contextWindow: number;
  supportsTools: boolean;
  supportsStructuredOutput: boolean;
  pricing: { inputPerMTok: number; outputPerMTok: number; currency: 'USD' };
}
```

- **Vercel AI SDK jest jedyną drogą do modeli od M1** (D16). `packages/ai` to cienka warstwa na AI SDK; żaden inny pakiet nie importuje SDK dostawców bezpośrednio. AI SDK to zwykła biblioteka Node.js, niezależna od platformy Vercel, więc działa identycznie w CLI (tryb CI) i w serwerze.
- Mapowanie `AiConnection.kind` → pakiet dostawcy:

  | `kind` | Pakiet |
  |---|---|
  | `openai` | `@ai-sdk/openai` |
  | `anthropic` | `@ai-sdk/anthropic` |
  | `google` | `@ai-sdk/google` |
  | `azure` | `@ai-sdk/azure` |
  | `openai-compatible` | `@ai-sdk/openai-compatible` (Ollama, LM Studio, vLLM, LiteLLM, OpenRouter) |
  | `ollama` | community provider dla Ollamy |

  Nowy dostawca = nowy pakiet `@ai-sdk/*` + jeden wpis w tym mapowaniu; reszta kodu się nie zmienia.
- W M1 (bez bazy) dostawca i model pochodzą ze zmiennych `CREX_AI_PROVIDER`, `CREX_AI_MODEL`, `CREX_AI_API_KEY`, `CREX_AI_BASE_URL`; od M4 z `AiConnection` i `ModelProfile` w UI.
- Tokeny do liczenia kosztu pochodzą z danych o zużyciu zwracanych przez AI SDK po każdym wywołaniu.
- Każda rola może używać innego modelu (np. mocny model do review, tańszy do weryfikacji). [S9]
- Structured output: jeśli model wspiera tryb JSON Schema, używamy go. Jeśli nie, prompt z opisem JSON → parsowanie zod → jedna próba naprawy → w razie porażki przebieg kończy się błędem z czytelnym komunikatem.
- Każde wywołanie zapisuje tokeny, koszt i czas (`LlmCall`).
- Wbudowany cennik popularnych modeli (plik JSON w repo, aktualizowany z wydaniami), edytowalny w UI. Modele lokalne: 0 lub własna stawka.

### 5.3 TrackerProvider

```ts
interface TrackerProvider {
  readonly kind: 'jira' | 'github-issues' | 'gitea-issues' | 'gitlab-issues';
  getTicket(key: string): Promise<Ticket | null>;
  postComment?(key: string, body: string): Promise<void>;   // zapis zwrotny, domyślnie wyłączony (D27)
}

interface Ticket {
  key: string; url: string; title: string; description: string;
  status?: string; labels: string[];
  acceptanceCriteria?: string;          // np. z wybranego custom field w Jirze
  customFields: Record<string, string>;
}
```

Wykrywanie kluczy nie należy do adaptera: robi to `core` wzorcem z konfiguracji (`tickets.keyPattern`) na nazwie brancha, tytule i opisie PR.

### 5.4 ContextProvider

```ts
interface ContextProvider {
  readonly level: 1 | 2;
  prepare(input: ContextInput): Promise<ReviewContext>;  // diffy + pełne pliki + metadane
  tools?(): ToolSet;                                     // tylko poziom 2: read_file, grep, list_dir
  dispose(): Promise<void>;
}
```

Poziom 2: płytki klon (`--depth`), bez submodułów i LFS, hooki wyłączone, katalog tymczasowy usuwany po przebiegu, limit rozmiaru repo. Narzędzia działają tylko w obrębie katalogu workspace (ochrona przed path traversal), bez dostępu do sieci i bez uruchamiania kodu.

## 6. Przebieg review

### 6.1 Etapy

```mermaid
sequenceDiagram
  participant V as VCS
  participant S as Server
  participant Q as Queue
  participant W as Worker (core)
  participant M as Model AI
  V->>S: webhook (podpisany)
  S->>S: weryfikacja podpisu, deduplikacja dostawy
  S->>Q: zadanie review (pr, sha, trigger)
  S-->>V: 202 Accepted
  Q->>W: zadanie
  W->>W: 1. effective config, 2. filtry (draft, autor, branch)
  W->>V: 3. diff, pliki, ticket
  W->>W: 4. wykrycie technologii, prompt packi, podział na grupy
  W->>M: 5. review (per grupa plików)
  W->>M: 6. weryfikacja znalezisk
  W->>W: filtrowanie, deduplikacja, limit
  W->>V: 7. review + podsumowanie + status
```

1. **Effective config:** instancja → profil → repozytorium → `.crex.yaml` z gałęzi bazowej → nadpisania z PR. Polityki `locked` aplikowane na końcu.
2. **Filtry wyzwalacza:** draft, autor na liście pomijanych (boty), wzorce branchy, etykieta `skip`. Przebieg pominięty jest zapisywany ze statusem `skipped` i powodem.
3. **Kontekst:** diff (pełny albo przyrostowy), pełne zmienione pliki z `headSha`, ticket zależnie od `tickets.mode`. Pliki pasujące do `ignore` odpadają (domyślna lista: lockfile, `dist/`, pliki minifikowane, binarne, wygenerowane).
4. **Technologie i prompty:** wykrywanie z plików projektu; do każdej grupy plików trafiają tylko pasujące prompt packi i `paths[].instructions`.
5. **Review:** model zwraca listę `Finding`. Duże PR-y dzielone na grupy plików mieszczące się w ~60% okna kontekstu modelu. W trybie `compliance` osobne wywołanie ocenia wymagania z ticketu względem całego diffa.
6. **Weryfikacja (D22):** dla każdego znaleziska model dostaje fragment kodu i znalezisko, zwraca `{ valid, inScope, adjustedSeverity?, reason }`. Potem kod (nie model): odrzucenie poniżej `minConfidence` i `minSeverity`, deduplikacja (ten sam plik, nachodzące linie, podobny tytuł, także względem otwartych komentarzy z poprzednich przebiegów), sortowanie po ważności, limit komentarzy w liniach (D24).
7. **Publikacja:**
   - komentarze w liniach jako jedno review (gdy provider wspiera),
   - znaleziska wskazujące linie spoza diffa albo ponad limit trafiają do podsumowania,
   - podsumowanie jako **jeden komentarz aktualizowany przy kolejnych przebiegach** [S5],
   - status check `crex/review` (D49, D59): `success` po publikacji, `skipped` dla pominiętego przebiegu, `failure` przy błędzie (z komunikatem w treści check runa), a od M5 także `failure`, gdy gate jest włączony i jest znalezisko ≥ progu,
   - koszt rzeczywisty w stopce.

### 6.2 Format znaleziska

```ts
interface Finding {
  file: string;
  startLine: number; endLine: number;      // linie w nowej wersji pliku
  severity: 'critical' | 'major' | 'minor' | 'nit';
  category: 'security' | 'bug' | 'performance' | 'maintainability' | 'tests' | 'style' | 'docs' | 'requirements';
  title: string;                           // jedno zdanie
  body: string;                            // Markdown, uzasadnienie
  suggestion?: { replacement: string };    // dokładny kod zastępujący linie startLine..endLine
  confidence: number;                      // 0..1
}
```

Walidacja w kodzie: plik musi być w diffie, linie muszą istnieć; komentarz w linii tylko wtedy, gdy linie leżą w hunku diffa.

### 6.3 Podsumowanie (szkic)

```
## CRex review
<2–5 zdań: co zmienia PR>

| Severity | Count |   ← tylko opublikowane
### Requirements (PROJ-123)          ← tryb compliance
| Requirement | Status | Note |
### Other findings                   ← poza diffem / ponad limit, zwinięte
---
Model: claude-main (review), local-qwen (verify) · Tokens: 41.2k in / 3.1k out · Cost: ~$0.18
Config: profile backend-strict · .crex.yaml · PR overrides: focus=security
```

### 6.4 Kolejne przebiegi (D25)

| Ustawienie | Zachowanie |
|---|---|
| `onPush: incremental` | Review tylko zakresu `lastReviewedSha..headSha`; pełne pliki z `headSha` jako kontekst. Po force-pushu (stary SHA nie jest przodkiem) – pełne review. |
| `onPush: full` | Pełne review przy każdym pushu. |
| `onPush: off` | Tylko na komendę / ręcznie. |
| Nowy push w trakcie przebiegu | Bieżący przebieg anulowany (`cancelled`), startuje nowy. |

Stare komentarze nie są automatycznie rozwiązywane.

### 6.5 Dyskusja w wątku (D28)
- Zdarzenie `comment.created` z `inReplyToId` wskazującym komentarz CRex (identyfikatory zapisujemy przy publikacji).
- `discussion: off | mention | always`, limit `maxRepliesPerThread` (domyślnie 3).
- Agent dostaje: oryginalne znalezisko, aktualny kod w tym miejscu, historię wątku. Odpowiada w wątku i zapisuje werdykt `maintained | conceded | clarified`. Te werdykty to dane pod przyszłe uczenie z feedbacku (D6).

### 6.6 Komendy w komentarzach
`/crex review [--full] [--focus security,bugs]`, `/crex skip`, `/crex config` (pokazuje effective config), `/crex help`.
Komendy przyjmowane tylko od użytkowników z uprawnieniem `write` do repozytorium [S6] – w publicznych repo każdy mógłby inaczej generować koszty.

### 6.7 Ochrona kosztów
- Szacunek przed startem (liczba tokenów diffa i kontekstu × cennik). Jeśli przekracza `limits.maxCostPerRun`, przebieg kończy się bez wywołania modelu i informuje o tym w PR.
- Limit `limits.maxCostPerPr` sumowany po wszystkich przebiegach i odpowiedziach w wątkach.
- Budżety miesięczne – poza MVP.

## 7. Konfiguracja

### 7.1 Warstwy [S1]

| # | Warstwa | Gdzie | Kto edytuje |
|---|---|---|---|
| 1 | Instance defaults | UI (DB) | admin |
| 2 | Profile (opcjonalny) | UI (DB) | admin |
| 3 | Repository | UI (DB) | admin |
| 4 | `.crex.yaml` | repo, gałąź bazowa | zespół przez PR |
| 5 | PR overrides | opis PR, etykiety, komendy | autor PR / osoby z `write` |

**Zmiana względem D10 (S1, zaakceptowana):** zamiast warstwy „organizacja / workspace” są **profile**. W self-hosted instancji zwykle jest jeden zespół, więc wielodostępowość (osobni użytkownicy i uprawnienia per organizacja) to koszt bez zysku. Profil daje to samo („wspólne ustawienia dla grupy repo”), a jest prostszy i elastyczniejszy, bo repo może dostać dowolny profil niezależnie od organizacji w VCS.

Scalanie: obiekty łączone głęboko, wartości proste i tablice zastępowane, wyjątki dopisywane: `ignore`, `paths`, `rules.files`.
`locked`: lista ścieżek kluczy (np. `gate.enabled`, `review.focus.security`) ustawiana na poziomie instancji lub profilu; niższe warstwy nie mogą ich zmienić, a próba jest odnotowana w effective config.

Połączenia, sekrety i modele **nie należą** do `.crex.yaml`. Plik w repo może tylko wskazać aliasy modeli, a admin może to zablokować.

### 7.2 `.crex.yaml` (przykład z wartościami domyślnymi)

```yaml
version: 1
language: en                    # język komentarzy (D5)

models:                          # aliasy zdefiniowane w UI
  review: default
  verify: default
  discussion: default

review:
  focus:                         # off | low | medium | high
    security: high
    bugs: high
    performance: medium
    maintainability: medium
    tests: low
    style: off
  minSeverity: minor             # critical | major | minor | nit (D23)
  minConfidence: 0.6
  maxInlineComments: 10          # D24
  verification: true             # D22
  context: api                   # api (poziom 1) | workspace (poziom 2)
  ignore:
    - "**/*.lock"
    - "**/dist/**"
  paths:
    - path: "src/api/**"
      instructions: "Every endpoint must check authorization."
  rules:
    files: [".crex/rules/*.md"]  # D26
    readAgentFiles: true         # AGENTS.md, CLAUDE.md, .cursor/rules

triggers:
  onOpen: true
  onReadyForReview: true
  skipDrafts: true
  onPush: incremental            # off | incremental | full
  labels: { run: "crex:review", skip: "crex:skip" }
  discussion: mention            # off | mention | always (D28)
  maxRepliesPerThread: 3
  branches: { include: ["**"], exclude: [] }
  skipAuthors: ["dependabot[bot]", "renovate[bot]"]

gate:
  enabled: false                 # D23
  failOn: critical

tickets:
  mode: context                  # off | context | compliance (D18)
  keyPattern: "[A-Z][A-Z0-9]+-\\d+"
  writeBack: false               # D27

limits:
  maxCostPerRun: 1.00            # USD
  maxCostPerPr: 5.00
```

### 7.3 Nadpisania z PR (D11)

```
<!-- crex
focus: { security: high }
ignore: ["docs/**"]
tickets: compliance
notes: "Refactor of auth middleware, check session handling"
-->
```

Dozwolone klucze: `focus`, `ignore` (dopisywane), `minSeverity`, `tickets`, `notes`, `skip`. Pozostałe są ignorowane z ostrzeżeniem w podsumowaniu. `notes` trafia do promptu jako dodatkowe wskazówki autora, oznaczone jako niezaufane.

### 7.4 Prompt packi (D26)
- Wbudowane: `packages/prompts/packs/<id>.md` z frontmatterem:
  ```md
  ---
  id: typescript-nestjs
  appliesTo:
    files: ["**/*.ts"]
    detect: { dependencies: ["@nestjs/core"] }
  ---
  - Check that controllers validate input DTOs ...
  ```
- Wykrywanie: `package.json` (zależności), `pom.xml`/`build.gradle`, `go.mod`, `Cargo.toml`, `*.csproj`, `composer.json`, `pyproject.toml`/`requirements.txt`, `Dockerfile`, pliki Terraform.
- Własne packi: w UI (instancja / profil) lub w repo w `.crex/rules/*.md`.
- Pliki agentowe (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules`) czytane z gałęzi bazowej jako kontekst, nigdy jako zmieniony kod.
- W MVP: packi dla TypeScript/JavaScript (Node, Angular, React), Python, Java/Kotlin, Go, C#, PHP, SQL, Docker, Terraform + packi obszarów (security, performance, tests). Reszta od społeczności.

## 8. Model danych (Prisma, w skrócie)

| Encja | Najważniejsze pola |
|---|---|
| `User` | email, name, passwordHash (argon2id), role `admin`/`member` |
| `Session` | userId, expiresAt |
| `EncryptedSecret` | ciphertext, iv, authTag, keyVersion (lub referencja `env:NAME`) |
| `VcsConnection` | kind, name, baseUrl, authType `app`/`token`, secretId, webhookSecretId |
| `AiConnection` | kind, name, baseUrl?, secretId? |
| `ModelProfile` | connectionId, alias (unikalny), modelId, contextWindow, supportsTools, supportsStructuredOutput, ceny |
| `TrackerConnection` | kind, baseUrl, secretId |
| `Profile` | name, config (JSON), locked (JSON) |
| `InstanceSettings` | config (JSON), locked (JSON) |
| `Repository` | connectionId (nazwa połączenia, w M2 zawsze `github`, D58), externalId, fullName, enabled, profileId?, config (JSON), trackerConnectionId? |
| `PullRequest` | repositoryId, number, lastReviewedSha, totalCost (summary comment odnajdywany po markerze, D62) |
| `ReviewRun` | pullRequestId, jobId (D64), trigger, baseSha, headSha, fromSha?, status (`queued`, `running`, `completed`, `skipped`, `failed`, od M5 `cancelled`; D61), stage, effectiveConfig (JSON), detectedTech (JSON), estimatedCost, cost, tokensIn, tokensOut, error, timestamps |
| `LlmCall` | runId, role, modelAlias, tokensIn, tokensOut, cost, latencyMs |
| `Finding` | runId, pola z 6.2, `placement` (`inline_comment`, `summary_comment`, `dropped`), `reason` (dlaczego nie inline comment: `outside_hunks`, `not_in_diff`, `ignored`, od M5 `over_limit`, `filtered_confidence`, `filtered_severity`, `filtered_verification`, `duplicate`; D60), verificationReason, externalCommentId, threadId |
| `ThreadMessage` | findingId, externalId, author, role `user`/`agent`, body, verdict? |
| `WebhookDelivery` | connectionId, deliveryId (nieunikalny: Redeliver wysyła ten sam, D63), eventType, receivedAt, outcome |
| `AuditLog` | userId, action, target, timestamp (zmiany połączeń, sekretów, polityk) |

Odrzucone znaleziska zapisujemy razem z powodem. To główne narzędzie do strojenia promptów i walki z szumem.

## 9. API i webhooki
- REST pod `/api/v1`, walidacja zod, typy dla Angulara przez Hono RPC.
- Webhooki: `POST /webhooks/:connectionId` – każde połączenie ma własny URL i sekret. `connectionId` to nazwa nadana przez admina, połączenie z env ma nazwę `github` (D58). Odpowiedź `202` od razu po zapisie zadania.
- Weryfikacja podpisów: GitHub `X-Hub-Signature-256` (HMAC-SHA256), Gitea/Forgejo `X-Gitea-Signature` / `X-Forgejo-Signature` (HMAC-SHA256), GitLab `X-Gitlab-Token` (porównanie w stałym czasie).
- Idempotencja: jedno zadanie na (PR, headSha, trigger) dzięki `singletonKey` i polityce `exclusive` w pg-boss (D64). `deliveryId` nie deduplikuje, bo Redeliver w GitHubie ma ten sam identyfikator i służy jako ręczne ponowienie (D63).
- `GET /healthz`, `GET /readyz`.

## 10. UI (Angular)

| Ekran | Zawartość |
|---|---|
| Kreator pierwszego uruchomienia | konto admina, sprawdzenie `CREX_MASTER_KEY`, pierwsze połączenie VCS i AI |
| Połączenia | VCS / AI / trackery; przycisk „Test connection”; aliasy modeli i cennik |
| Repozytoria | import listy z VCS, włączanie, przypisanie profilu i trackera, instrukcja konfiguracji webhooka |
| Edytor konfiguracji | formularz dla najczęstszych ustawień + edytor YAML z walidacją schematu (CodeMirror); podgląd effective config ze źródłem każdej wartości |
| Profile i polityki | edycja profili, ustawienia instancji, klucze `locked` |
| Przebiegi | lista z filtrami; szczegóły: oś czasu etapów, znaleziska opublikowane i odrzucone z powodami, wywołania LLM, tokeny, koszt, przycisk „Run again” |
| Prompt packi | podgląd wbudowanych, edycja własnych |
| Użytkownicy | lokalne konta (admin) |

## 11. Bezpieczeństwo
- **Sekrety:** AES-256-GCM, klucz z `CREX_MASTER_KEY` (32 bajty, base64), `keyVersion` pod rotację. Aplikacja nie startuje bez klucza. Sekrety nigdy nie są zwracane przez API ani logowane.
- **Prompt injection:** treść PR, diffa, ticketów i komentarzy jest w promptach wyraźnie oddzielona jako niezaufana. Model nie ma narzędzi wykonujących akcje; publikuje tylko kod CRex na podstawie zwalidowanych danych.
- **Konfiguracja:** `.crex.yaml` i pliki z regułami czytane z gałęzi bazowej (autor PR nie może osłabić review w tym samym PR); polityki `locked`.
- **Komendy:** tylko od użytkowników z `write`.
- **Poziom 2:** tylko odczyt, bez sieci, bez uruchamiania kodu, katalog tymczasowy, limit rozmiaru.
- **Tokeny VCS:** minimalne uprawnienia; w dokumentacji lista wymaganych scope'ów per provider.
- **Hasła:** argon2id; limit prób logowania.
- **Gate:** CRex tylko ustawia status. Faktyczna blokada merge wymaga ustawienia wymaganego statusu w ochronie gałęzi po stronie VCS (lub kodu wyjścia w CI). [S7]

## 12. Uwierzytelnianie w providerach

| Provider | MVP |
|---|---|
| GitHub | GitHub App (zalecane: tożsamość bota, krótkotrwałe tokeny, Checks API). W M2 rejestrowana ręcznie i podana w zmiennych środowiskowych (D54); manifest flow jednym kliknięciem z UI od M4. Alternatywnie fine-grained PAT, w trybie serwera najwcześniej w M4: PAT nie tworzy check runów, więc status check to wtedy commit status (D66). [S4] |
| Gitea / Forgejo | Token konta bota |
| GitLab | Project/group access token lub token konta bota |
| Jira | Cloud: email + API token; Data Center: personal access token |

## 13. Wdrożenie
- Jeden obraz (`node:26-alpine`): serwer, zbudowany Angular, CLI.
- `docker-compose.yml`: `crex` + `postgres`, wolumen na dane Postgresa i katalog tymczasowy workspace.
- Migracje Prisma uruchamiane przy starcie (`crex migrate`); schemat pg-boss wyłączony z migracji Prismy.
- Zmienne: `DATABASE_URL`, `CREX_MASTER_KEY`, `CREX_PUBLIC_URL` (do URL-i webhooków pokazywanych w UI, od M4), `CREX_ROLE`, `CREX_LOG_LEVEL`, `CREX_WORKER_CONCURRENCY` (domyślnie 2, D51).
- Od M2 w trybie serwera: `CREX_GITHUB_APP_ID`, `CREX_GITHUB_APP_PRIVATE_KEY`, `CREX_GITHUB_WEBHOOK_SECRET`, opcjonalnie `CREX_GITHUB_API_URL` dla GHES (D54), oraz `CREX_AI_PROVIDER`, `CREX_AI_MODEL`, `CREX_AI_API_KEY`, `CREX_AI_BASE_URL` jak w trybie CI (D46). Od M4 połączenia i modele przechodzą do bazy.
- Tryb CI: ten sam obraz, `crex review`; zmienne `CREX_VCS_TOKEN`, `CREX_AI_PROVIDER`, `CREX_AI_MODEL`, `CREX_AI_API_KEY`, `CREX_AI_BASE_URL`. Gotowe przykłady dla GitHub Actions, GitLab CI i Gitea/Forgejo Actions.

## 14. Testy i jakość

### 14.1 Testy kodu
- `core`: testy jednostkowe z fałszywym `VcsProvider` i atrapą modelu (`MockLanguageModel` z AI SDK).
- Adaptery VCS: wspólny zestaw testów kontraktowych uruchamiany na każdym adapterze, na nagranych odpowiedziach HTTP.
- Integracja: prawdziwe Gitea i Forgejo w kontenerach (testcontainers) w każdym CI; GitLab jest ciężki, więc w nocnym przebiegu.

### 14.2 Ewaluacja jakości review
Mały zestaw PR-ów z celowo wprowadzonymi błędami (i PR-ów bez błędów) + skrypt, który liczy precyzję i trafienia dla danej kombinacji modelu i promptów. Uruchamiany przed zmianą promptów lub domyślnych modeli. Bez tego zmiany promptów to zgadywanie.

### 14.3 Metryka produktu
Odsetek opublikowanych komentarzy, które nie zostały odrzucone (wątek z werdyktem `conceded`, reakcja 👎, rozwiązanie bez zmiany kodu). Dane zbierane w MVP, dashboard poza MVP.

## 15. Propozycje (wszystkie zaakceptowane 2026-11-28, D30)

| # | Propozycja | Uzasadnienie |
|---|---|---|
| S1 | Profile zamiast warstwy organizacji (7.1) | Tak – prościej, bez wielodostępowości |
| S2 | Tryb CI bez bazy danych (4.3) | Tak – zero infrastruktury dla trybu CI |
| S3 | Jeden proces domyślnie, role przez `CREX_ROLE` (4.2) | Tak |
| S4 | GitHub: App przez manifest flow + PAT jako alternatywa (12) | Tak |
| S5 | Jeden komentarz podsumowania aktualizowany przy kolejnych przebiegach (6.1) | Tak – mniej szumu w PR |
| S6 | Komendy tylko od osób z `write` (6.6) | Tak |
| S7 | Gate = status; blokada przez ochronę gałęzi w VCS lub kod wyjścia w CI (11) | Tak – CRex nie powinien zarządzać ustawieniami repo |
| S8 | Kolejność etapów: najpierw CLI na GitHubie (16) | Tak – najszybciej daje coś działającego |
| S9 | Osobne modele dla ról review / verify / discussion (5.2) | Tak – pozwala obniżyć koszty |
| S10 | Node.js LTS jako runtime (4.4); od D32 Node.js 26 | Tak |

## 16. Etapy realizacji

| Etap | Zakres | Efekt |
|---|---|---|
| M0 | Monorepo, lint, testy, CI projektu, Prisma, docker compose | Szkielet, który się buduje |
| M1 | `core` + `crex review` (CLI) na GitHubie; kontekst poziom 1; `packages/ai` na Vercel AI SDK ze wszystkimi dostawcami z 2.1 (testowani w M1 przede wszystkim: Anthropic i Ollama przez API zgodne z OpenAI); podsumowanie + komentarze w liniach. Szczegóły: D33–D44 | **Pierwsze użyteczne review w CI** |
| M2 | Serwer: webhooki, kolejka, baza, historia przebiegów; GitHub App. Szczegóły: D46–D68 | Review automatycznie po otwarciu PR |
| M3 | Adapter Gitea + Forgejo | Dogfooding u autora |
| M4 | Warstwy konfiguracji + UI: połączenia, repozytoria, edytor konfiguracji, przebiegi | Konfiguracja bez edycji plików |
| M5 | Weryfikacja, filtry `minSeverity` / `minConfidence` i limit komentarzy, sugestie zmian, wykrywanie technologii + prompt packi, review przyrostowe z deduplikacją (wtedy `synchronize` w przykładowym workflow), gate, cennik, koszt i limity (D33, D43) | Jakość i kontrola kosztów |
| M6 | Trackery (Jira, issues z VCS), tryb `compliance` | Ocena wymagań |
| M7 | Adapter GitLab | Trzeci provider |
| M8 | Dyskusja w wątku, komendy, kontekst poziom 2 | Interakcja z agentem |
| M9 | Ewaluacja jakości, dokumentacja, przykłady CI, wydanie 0.1.0 (po wyborze licencji, D29) | Publiczne wydanie |
