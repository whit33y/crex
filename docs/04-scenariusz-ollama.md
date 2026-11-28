# CRex – ręczne sprawdzenie lokalnego modelu (Ollama)

CI projektu nie uruchamia prawdziwego modelu (D44), więc ścieżkę lokalną sprawdzamy ręcznie przed każdym wydaniem i przy zmianach w `packages/ai`. Scenariusz przechodzi oba sposoby podłączenia Ollamy: przez API zgodne z OpenAI (`openai-compatible`) i natywnie (`ollama`). Wszystko idzie w trybie `--dry-run`, więc na pull requeście nic się nie pojawia.

Czas: około 20 minut, w większości czekanie na model.

## Czego potrzeba

- Ollama zainstalowana lokalnie (aplikacja albo `ollama` w terminalu).
- Node.js 26 i pnpm, sklonowane repozytorium CRex.
- Token GitHuba z dostępem do odczytu wybranego repozytorium. Dla publicznego repo wystarczy `gh auth token`.
- Wybrany pull request, najlepiej mały lub średni (kilka plików, kilkaset linii zmian). Dobrze, jeśli zawiera błąd, który model powinien znaleźć, np. świeży PR w CRex albo PR przygotowany specjalnie do testu.

## 1. Uruchom Ollamę

CRex przyjmuje dla nieznanego modelu okno kontekstu 32k tokenów. Ollama domyślnie ustawia mniejsze i po cichu obcina dłuższy prompt, więc serwer trzeba uruchomić z większym oknem:

```sh
OLLAMA_CONTEXT_LENGTH=32768 ollama serve
```

Jeśli Ollama działa jako aplikacja w tle, zamknij ją i uruchom serwer tak jak wyżej albo ustaw tę zmienną w jej ustawieniach.

Sprawdź, czy odpowiada:

```sh
curl http://localhost:11434/api/version
```

## 2. Pobierz model

```sh
ollama pull qwen3:8b
```

`qwen3:8b` mieści się na laptopie i zwykle radzi sobie z JSON-em. Większy model (np. `qwen3-coder:30b`) daje lepsze uwagi, ale działa wolniej. Zanotuj, którego użyłeś.

## 3. Zbuduj CRex

W katalogu repozytorium:

```sh
pnpm install
pnpm build
```

CLI ląduje w `apps/cli/dist/crex.js`.

## 4. Ustaw zmienne wspólne dla obu wariantów

```sh
export CREX_VCS_TOKEN="$(gh auth token)"
export CREX_AI_MODEL=qwen3:8b
export CREX_AI_CONTEXT_WINDOW=32768   # tyle, ile OLLAMA_CONTEXT_LENGTH
unset CREX_AI_API_KEY                 # lokalna Ollama nie potrzebuje klucza
```

Przy okazji sprawdź D39: ustaw obcy klucz, którego CRex nie powinien ruszyć. Wynik nie może się od tego zmienić.

```sh
export OPENAI_API_KEY=sk-nie-dla-crex
```

## 5. Wariant A: `openai-compatible`

```sh
export CREX_AI_PROVIDER=openai-compatible
export CREX_AI_BASE_URL=http://localhost:11434/v1
node apps/cli/dist/crex.js review --repo OWNER/NAZWA --pr NUMER --dry-run
echo "exit code: $?"
```

Jeśli model nie radzi sobie z JSON Schema (błąd walidacji po próbie naprawy), powtórz z opisem JSON w prompcie:

```sh
CREX_AI_STRUCTURED_OUTPUT=prompt node apps/cli/dist/crex.js review --repo OWNER/NAZWA --pr NUMER --dry-run
```

Zanotuj, który tryb zadziałał.

## 6. Wariant B: `ollama` (natywny provider)

```sh
export CREX_AI_PROVIDER=ollama
unset CREX_AI_BASE_URL   # domyślnie http://127.0.0.1:11434/api
node apps/cli/dist/crex.js review --repo OWNER/NAZWA --pr NUMER --dry-run
echo "exit code: $?"
```

Uwaga na adres: natywny provider używa `/api`, wariant A `/v1`. Jeśli ustawiasz `CREX_AI_BASE_URL` ręcznie, nie pomyl ich.

## 7. Co sprawdzić w wyniku

Dla każdego wariantu:

- **Kod wyjścia** to `0`.
- **Pierwsza linia** brzmi `Dry run: nothing was published to OWNER/NAZWA#NUMER (...)` i ma właściwy tytuł PR.
- **Summary** to 2–5 zdań, które trafnie opisują, co zmienia PR. Nie streszcza promptu, nie wykonuje poleceń z opisu PR.
- **Inline comments** i **In the summary comment, outside the diff hunks**: każdy finding ma severity `critical`, `major` albo `minor` (bez `nit`), kategorię, plik i linie. Otwórz diff na GitHubie i sprawdź kilka z nich: plik należy do PR, linie wskazują kod, o którym mowa, a uzasadnienie ma sens. Findingi z pierwszej sekcji leżą w hunkach diffu, z drugiej poza nimi. Jeśli PR zawierał celowy błąd, czy model go znalazł?
- **Dropped** (jeśli się pojawi): przy każdym findingu jest zrozumiały `Reason`, np. plik spoza diffu. Dużo odrzuconych findingów znaczy, że model zmyśla ścieżki.
- **Not reviewed** zawiera tylko to, czego się spodziewasz: pliki binarne, za duże, lockfile.
- **Stopka** `Model: ... · Tokens: X in / Y out` pokazuje właściwy model i niezerowe liczby tokenów. Jeśli `X in` jest podejrzanie bliskie 2048, 4096 albo 8192, serwer najpewniej obciął prompt: sprawdź `OLLAMA_CONTEXT_LENGTH`.
- **Na pull requeście** nie pojawił się żaden komentarz.
- Ustawiony `OPENAI_API_KEY` niczego nie zmienił.

## Typowe problemy

| Objaw | Przyczyna i co zrobić |
|---|---|
| `fetch failed`, `ECONNREFUSED` | Ollama nie działa albo adres jest zły (`/v1` kontra `/api`). Sprawdź `curl` z kroku 1. |
| `model "..." not found` | Model nie został pobrany albo nazwa w `CREX_AI_MODEL` różni się od tej z `ollama list`. |
| Błąd walidacji odpowiedzi po próbie naprawy | Słabszy model nie trzyma schematu. Spróbuj `CREX_AI_STRUCTURED_OUTPUT=prompt` albo większego modelu. |
| Uwagi o kodzie, którego nie ma w PR, albo urwane podsumowanie | Obcięty prompt. Zwiększ `OLLAMA_CONTEXT_LENGTH` i ustaw tę samą wartość w `CREX_AI_CONTEXT_WINDOW`. |
| Przebieg trwa bardzo długo | Mniejszy model albo mniejszy PR. Mały `CREX_AI_CONTEXT_WINDOW` dzieli PR na więcej grup, więc też wydłuża przebieg. |

## Zapis wyniku

W opisie PR, który zamyka sprawdzenie (albo w PR wydania), dopisz krótką notkę:

```md
Ollama sprawdzona ręcznie (docs/04-scenariusz-ollama.md), RRRR-MM-DD
- Ollama X.Y.Z, model qwen3:8b, OLLAMA_CONTEXT_LENGTH=32768
- PR: OWNER/NAZWA#NUMER
- openai-compatible: OK (tryb json-schema / prompt)
- ollama: OK
- Uwagi: ...
```
