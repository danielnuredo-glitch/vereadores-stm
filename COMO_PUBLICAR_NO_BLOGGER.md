# Como publicar no Blogger (`https://www.danielnufi.com.br/p/vereadores.html`) com atualização 100% automática

Este projeto já está pronto para funcionar no seu blog no **Blogger**, buscando os dados oficiais do SAPL da Câmara Municipal de Santarém-PA de forma **totalmente automática e gratuita** via GitHub Actions + GitHub Pages.

---

## Como funciona na prática

1. **Todo dia às 23h (horário de Brasília)**, o GitHub Actions executa automaticamente `scripts/atualizar_dados.mjs`.
2. O script consulta a **API oficial do SAPL** (`https://sapl.santarem.pa.leg.br/api/`), recalcula presença, proposições e votações nominais e salva os JSONs leves em `docs/data/`.
3. O **GitHub Pages** disponibiliza esses JSONs publicamente com HTTPS e CORS liberado.
4. A sua página no Blogger (`https://www.danielnufi.com.br/p/vereadores.html`) lê esses JSONs automaticamente sempre que um leitor abre a página — **sem você nunca mais precisar editar o Blogger ou baixar dados manualmente**.

---

## Passo a passo (leva ~5 minutos, faz só 1 vez)

### Passo 1 — Subir esta pasta para um repositório no GitHub
1. Crie um repositório **público** no GitHub (ex.: `vereadores-stm`).
2. Envie todos os arquivos desta pasta para o repositório (`scripts/`, `docs/`, `blogger/`, `.github/`).

### Passo 2 — Ativar o GitHub Pages (pasta `/docs`)
1. No repositório do GitHub, vá em **Settings → Pages**.
2. Em **Build and deployment → Source**, selecione **Deploy from a branch**.
3. Escolha a branch **`main`** e a pasta **`/docs`**, e clique em **Save**.
4. Em ~1 minuto, seus dados estarão públicos em:
   `https://SEU_USUARIO.github.io/vereadores-stm/data/resumo.json`

### Passo 3 — Ativar a atualização diária automática (GitHub Actions)
1. No repositório do GitHub, vá em **Settings → Actions → General**.
2. Em **Workflow permissions**, marque **Read and write permissions** e salve.
3. Vá na aba **Actions**, clique em **Atualizar dados oficiais dos vereadores (SAPL Santarém)** e clique em **Run workflow** para testar na hora. Depois disso, ele rodará sozinho toda noite às 23h.

### Passo 4 — Colar o HTML no Blogger (`danielnufi.com.br/p/vereadores.html`)
1. Abra o arquivo `blogger/vereadores-blogger.html`.
2. Na linha perto do início do `<script>`:
   ```js
   const DATA_BASE_URL = window.VSTM_DATA_BASE_URL || 'https://SEU_USUARIO.github.io/vereadores-stm/data';
   ```
   Troque `SEU_USUARIO` (e o nome do repositório, se diferente de `vereadores-stm`) pelo endereço real do seu GitHub Pages.
3. No painel do **Blogger**, abra a página **Vereadores** (`/p/vereadores.html`), mude o editor para **Visualização em HTML** (ícone `<>`), cole todo o conteúdo de `blogger/vereadores-blogger.html` e clique em **Atualizar / Publicar**.

---

## Como atualizar ou testar localmente no seu computador
- Para atualizar os dados localmente agora:
  ```powershell
  node scripts/atualizar_dados.mjs
  ```
- Para visualizar o site localmente antes de publicar no Blogger:
  ```powershell
  npx --yes serve docs
  ```
  (ou abra via servidor local em `docs/index.html`).
