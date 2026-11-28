# Research: jak rozwiązują AI code review inni (stan: 2026-11-28)

Cel: zebrać wzorce z istniejących narzędzi, zanim zaprojektujemy własną aplikację (roboczo: **CRex**).
Źródła są na końcu. Liczby podawane przez dostawców (precyzja, catch rate) traktujemy jako marketing, dopóki nie są niezależnie potwierdzone.

## 1. Przegląd narzędzi

| Narzędzie | Model działania | Kontekst poza diffem | Konfiguracja | VCS | Licencja / hosting |
|---|---|---|---|---|---|
| **CodeRabbit** | Klonuje repo do efemerycznego sandboxa (microVM), uruchamia 40+ linterów/SAST, agent sam pisze skrypty (cat, grep, ast-grep) żeby badać kod | Code graph, sandbox, linked issues, "learnings" | `.coderabbit.yaml`: `path_instructions` (glob + instrukcja w języku naturalnym), `path_filters`, knowledge base, czyta też `CLAUDE.md` itp. | GitHub, GitLab, Bitbucket, Azure DevOps | SaaS, self-hosted tylko enterprise |
| **Greptile** | Indeksuje całe repo do grafu (funkcje, klasy, importy, zależności), równoległe agenty oceniają wpływ zmian poza diffem | Graf repo + repozytoriów sąsiednich | Reguły w języku naturalnym, scope per repo/ścieżka, `greptile.json`, katalog `greptile/rules`, auto-czytanie `AGENTS.md`, `CLAUDE.md`, cursor rules | GitHub, GitLab | SaaS, enterprise self-hosted |
| **DeepSource** (obecnie w Harness) | Hybryda: 5000+ deterministycznych reguł statycznych, ich wyniki są "ziarnami" dla agenta AI, który ma dostęp do grafu i wyszukiwania | Analiza statyczna + graf | `.deepsource.toml`, analizatory per język | GitHub, GitLab, Bitbucket, Azure | SaaS, enterprise on-prem |
| **Qodo Merge / PR-Agent** | Komendy (`/review`, `/describe`, `/improve`, `/ask`) wywoływane webhookiem, z CLI lub z CI | Głównie diff + metadane PR, ticket | `.pr_agent.toml`, prompty konfigurowalne w TOML | GitHub, GitLab, Bitbucket, Azure DevOps, **Gitea** (tylko OSS) | PR-Agent: **MIT, Python**; Qodo: SaaS/on-prem |
| **Kodus (Kody)** | Monorepo NestJS: `api`, `web` (Next.js), `worker` (kolejka review), `webhooks` (ingest), osobny serwis AST | Serwis AST + relacje, reguły, pamięć | Reguły w języku naturalnym, dashboard | GitHub, GitLab, Bitbucket, Azure, **Forgejo** | **AGPLv3, TypeScript**, self-hosted, BYO model |

Wniosek: najbliżej naszego pomysłu (TS, wiele VCS, dowolny model, self-hosted) jest **Kodus**. Warto przeczytać jego kod jako punkt odniesienia, nawet jeśli piszemy własne rozwiązanie. AGPL wyklucza praktycznie fork, jeśli aplikacja ma być produktem zamkniętym.

## 2. Wzorce, które się powtarzają

### 2.1 Szum to problem numer jeden
- Badanie 31 073 komentarzy CodeRabbit (arXiv 2607.03316, lipiec 2026): **36,4% zaakceptowanych**, 56,3% odrzuconych. Wśród odrzuconych: 43,3% false positives, 10% poza zakresem PR, 4,7% duplikaty. Autorzy rekomendują filtry predykcyjne ("quality gates") przed publikacją komentarza.
- Badanie wywiadów (arXiv 2505.16339): false positives obniżają zaufanie i odciągają uwagę od realnych problemów.
- Często cytowany próg Google: narzędzie w code review powinno mieć < 10% "effective false positives" (nie zweryfikowane u źródła).

**Dla nas:** precyzja ważniejsza niż recall. Potrzebny etap weryfikacji/filtrowania znalezisk, progi ważności, limit komentarzy, deduplikacja, mierzenie acceptance rate od pierwszego dnia.

### 2.2 Kontekst poza diffem – trzy podejścia
1. **Diff + pobieranie plików przez API providera** – tanie, proste, płytkie (PR-Agent).
2. **Klon repo w sandboxie + agent z narzędziami** (read, grep, ast-grep, lintery) – CodeRabbit. Elastyczne, ale wymaga izolacji (kod z PR jest niezaufany).
3. **Indeks/graf kodu** (tree-sitter, relacje, embeddingi) – Greptile, Kodus. Najlepszy kontekst, najwięcej infrastruktury, trzeba utrzymywać indeks.

### 2.3 Konfiguracja jako kod + hierarchia
- Plik w repo (`.coderabbit.yaml`, `greptile.json`, `.pr_agent.toml`) plus ustawienia organizacji w panelu.
- Instrukcje per ścieżka (glob → instrukcja w języku naturalnym).
- Filtry ścieżek (lockfile, generated, binaria).
- Automatyczne wczytywanie istniejących plików z zasadami: `AGENTS.md`, `CLAUDE.md`, `.cursor/rules`. Uwaga z docs CodeRabbit: pliki z zasadami trzeba traktować jako kontekst, a nie jako zmieniony kod.

### 2.4 Uczenie się z feedbacku
- CodeRabbit "learnings": preferencje zespołu wyciągane z rozmów z botem, zapisywane per organizacja i stosowane tylko gdy pasują do zmiany.
- Greptile: automatyczne odkrywanie reguł z dyskusji w PR i reakcji (👍/👎).

### 2.5 Integracja z trackerami
- CodeRabbit: wykrywa klucze zadań (Jira, Linear) w tytule PR, opisie i **nazwie brancha**. Pobiera tytuł, opis, status, tagi, wybrane custom fields (bez komentarzy). Generuje tabelę "cele z ticketu → spełnione / niespełnione" i flaguje braki.
- Rozróżnia ticket "do oceny" od ticketu "tylko jako kontekst".

### 2.6 Wyzwalacze
- Webhook / App (PR opened, synchronize, ready for review), komendy w komentarzach (`@bot review`, `/review`), uruchomienie z CI (PR-Agent jako GitHub Action / GitLab CI job), ręcznie z UI.
- Review przyrostowe: po nowych commitach tylko zmiany od ostatniego review.

### 2.7 Abstrakcja modeli AI
- Wszyscy "BYO key" + lokalne modele w wersjach enterprise/self-hosted.
- W TS naturalny wybór: **Vercel AI SDK** – oficjalne pakiety OpenAI, Anthropic, Azure, Bedrock, Vertex/Google, Mistral; `createOpenAICompatible` dla LM Studio, vLLM, LiteLLM; community provider dla Ollamy. Wspólne API dla structured output i tool calling. Ryzyko: jakość tool calling i JSON-a w małych lokalnych modelach.

## 3. Specyfika providerów VCS (pułapki)

- **GitHub:** GitHub App (najlepsze uprawnienia, Checks API, suggested changes).
- **GitLab:** webhook + token (projekt/grupa), discussions na diffie z pozycją (`base_sha`, `head_sha`, `start_sha`).
- **Bitbucket:** Cloud i Data Center to dwa różne API.
- **Gitea / Forgejo:** API podobne do GitHuba, ale:
  - komentarze w PR przychodzą jako event `issue_comment`, nowe commity jako `synchronized`,
  - brak `refs/pull/N/merge` (jest tylko `refs/pull/N/head`), więc nie ma "podglądu merge commita",
  - Forgejo i Gitea się rozjeżdżają, więc trzeba testować oba.

## 4. Źródła

- CodeRabbit: [path instructions / review instructions](https://docs.coderabbit.ai/guides/review-instructions), [yaml template](https://docs.coderabbit.ai/reference/yaml-template), [learnings](https://docs.coderabbit.ai/knowledge-base/learnings), [architecture](https://docs.coderabbit.ai/overview/architecture), [context engineering](https://www.coderabbit.ai/blog/context-engineering-ai-code-reviews), [Google Cloud: jak zbudowano agenta na Cloud Run](https://cloud.google.com/blog/products/ai-machine-learning/how-coderabbit-built-its-ai-code-review-agent-with-google-cloud-run), [lista narzędzi](https://docs.coderabbit.ai/tools/list), [linked issues](https://docs.coderabbit.ai/guides/linked-issues), [Jira](https://docs.coderabbit.ai/integrations/jira)
- Greptile: [graph-based codebase context](https://www.greptile.com/docs/how-greptile-works/graph-based-codebase-context), [key features](https://www.greptile.com/docs/code-review/key-features), [learning](https://www.greptile.com/learning)
- DeepSource: [Autofix AI](https://deepsource.com/blog/autofix-ai), [docs Autofix](https://docs.deepsource.com/docs/autofix), [Show HN: Autofix Bot](https://hn.nuxt.dev/item/46237358)
- Qodo / PR-Agent: [PR-Agent GitHub](https://github.com/Codium-ai/pr-agent), [instalacja](https://qodo-merge-docs.qodo.ai/installation), [wsparcie providerów](https://docs.qodo.ai/install-and-configure/git-provider-feature-support.md)
- Kodus: [repo kodus-ai](https://github.com/kodustech/kodus-ai), [docs](https://docs.kodus.io/), [self-hosted](https://kodus.io/self-hosted-ai-code-review/), [Forgejo webhook](https://docs.kodus.io/how_to_deploy/en/platforms/forgejo/forgejo_webhook)
- Badania: [Is Agentic Code Review Helpful? (arXiv 2607.03316)](https://www.alphaxiv.org/abs/2607.03316v1), [Rethinking Code Review Workflows with LLM Assistance (arXiv 2505.16339)](https://arxiv.org/pdf/2505.16339), [Augment: AI code review accuracy](https://www.augmentcode.com/guides/ai-code-review-accuracy)
- Forgejo: [przewodnik po webhookach](https://hookdeck.com/webhooks/platforms/guide-to-forgejo-webhooks-features-and-best-practices.md)
- Vercel AI SDK: [providers and models](https://ai-sdk.dev/docs/foundations/providers-and-models), [OpenAI-compatible](https://ai-sdk.dev/v7/providers/openai-compatible-providers), [community providers](https://v6.ai-sdk.dev/providers/community-providers)
