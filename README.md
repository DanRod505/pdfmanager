# PDF Manager

Ferramentas de PDF **100% locais, offline, privadas, ilimitadas e em lote** — inspiradas no iLovePDF, mas sem enviar nenhum arquivo para a internet. Roda no navegador ou como um executável local (Windows, Linux e macOS).

## Ferramentas

| Categoria | Ferramentas |
|---|---|
| **Assinatura digital** | **Corrigir assinatura digital** — fixa a aparência da assinatura na página para que ela apareça em qualquer leitor |
| Segurança | Proteger com senha (AES-256 + permissões) · Remover senha/restrições |
| Otimizar | OCR (texto pesquisável, português/inglês) · Comprimir (3 níveis + personalizado) · Reparar |
| Organizar | Juntar · Dividir · Organizar páginas (visual, arrastar e soltar) · Remover e extrair páginas (visual, com seleção múltipla) · Girar |
| Converter | Imagem → PDF · PDF → JPG/PNG |
| Editar | Marca d'água · Números de página · Metadados |
| **Fluxo em lote** | Encadeia etapas e aplica em todos os arquivos com um clique (ex.: *corrigir assinatura → comprimir → proteger com senha*) |

Todas aceitam **vários arquivos ou pastas inteiras** (arraste e solte), processam em paralelo usando todos os núcleos do processador e permitem **baixar tudo em .zip** ou **salvar direto em uma pasta** (Chrome/Edge).

## A assinatura que "some"

Em um PDF assinado com certificado digital, o carimbo visual da assinatura não fica no conteúdo da página: ele é uma *anotação* (um campo de assinatura) desenhada por cima. Vários leitores (navegadores, alguns visualizadores e impressoras) escondem ou não desenham esses campos. Por isso a assinatura parece sumir.

O processo atual (rodar OCR em uma ferramenta de terceiros) funciona porque transforma a página inteira em imagem, assinatura incluída. A ferramenta **Corrigir assinatura digital** resolve isso de duas formas:

- **Vetorial (recomendado):** copia a aparência da assinatura (e de campos de formulário, carimbos e anotações) para dentro do conteúdo da página. É instantâneo, mantém a qualidade e o texto original selecionável, e o arquivo continua pequeno.
- **Imagem + OCR:** igual ao processo atual. Cada página vira imagem e o texto é reconhecido por OCR local.

> ⚠️ Nos dois métodos, o arquivo gerado **mostra** a assinatura, mas deixa de conter a assinatura criptográfica, que não pode ser validada. O mesmo já acontece com o OCR. Guarde o original assinado para fins de validação jurídica.

PDFs com restrições do proprietário, comuns em documentos assinados, também são tratados automaticamente.

## Como usar

### Opção 1: Central de Programas (recomendado no Windows)

Baixe [`CentralDeProgramas.exe`](https://github.com/DanRod505/pdfmanager/releases/latest/download/CentralDeProgramas.exe) e abra uma vez. Ela se instala na pasta do usuário (sem administrador), cria atalhos e, a partir daí, instala, abre e **atualiza** o PDF Manager e os próximos programas.

### Opção 2: instalar como aplicativo (sem aviso do Windows)

Abra o endereço da aplicação no Edge ou no Chrome e clique em **Instalar app** (botão no topo da página, ou no ícone de instalação da barra de endereços). Ela aparece no menu Iniciar com ícone próprio, abre em janela própria e funciona **sem internet** depois da primeira abertura. Não há `.exe`, então o Windows não mostra aviso.

O endereço pode ser o GitHub Pages (workflow "Publicar no GitHub Pages") ou um servidor da intranet com HTTPS. Os arquivos continuam sendo processados só no computador de quem usa.

### Opção 3: executável

Baixe o executável na aba **Actions** (artefatos do último build) ou em **Releases** e dê dois cliques:

- Windows: `PDFManager.exe`
- Linux: `pdfmanager-linux`
- macOS: `pdfmanager-mac-arm64` (Apple Silicon) ou `pdfmanager-mac-intel`

Ele abre o PDF Manager em uma janela própria do Edge/Chrome. O servidor roda apenas em `127.0.0.1` e nada sai do computador. Ao fechar a janela, o programa encerra sozinho depois de alguns minutos.

Parâmetros opcionais: `--port 47321`, `--no-browser`, `--keep`.

> No Windows, por ser um executável sem assinatura de código, o SmartScreen pode pedir confirmação ("Mais informações → Executar assim mesmo").

### Opção 4: navegador (qualquer servidor estático)

O conteúdo de `dist/` (ou `pdfmanager-web.zip`) pode ser publicado em qualquer servidor estático da intranet, no GitHub Pages ou no IIS. Todo o processamento continua acontecendo no navegador de quem acessa.

## Central de Programas: publicar versões e programas

Tudo o que a Central mostra sai de [`catalog/apps.json`](catalog/apps.json).

- **Versão nova do PDF Manager:** aumente a versão em `package.json` e em `catalog/apps.json`, escreva as novidades em `notes` e envie para o branch principal. O GitHub compila, testa no Windows e publica. Quem usa a Central vê o botão **Atualizar**.
- **Versão nova da Central:** aumente `launcher.version`. Ela se atualiza sozinha.
- **Outro programa:** acrescente um item em `apps` com `id`, `name`, `description`, `icon` (em `catalog/icons/`), `version`, `notes` e mais `url` (HTTPS), `sha256` e `size` do arquivo. Para programas com vários arquivos, use `"kind": "zip"` e `"exe": "pasta/programa.exe"`.
- **Relatos de problemas:** `support` define o destino. `type` pode ser `whatsapp`, `email` ou `link`, com o endereço em `value`. Vazio, o relato é copiado ou salvo em arquivo. **O valor fica público.**

Uma versão publicada nunca é trocada: para corrigir, publique outra com número maior. A Central só instala arquivos cujo SHA-256 confere com o do catálogo.

## Desenvolvimento

Requisitos: Node 22+ (e Go 1.22+ para gerar os executáveis).

```bash
npm install
npm run dev            # servidor de desenvolvimento
npm run build          # gera dist/
npm run build:desktop  # gera dist/ + executáveis em desktop/bin/
npm run check          # verificação de tipos
```

### Arquitetura

- **Interface:** Svelte 5 + Vite, com estética neumórfica (tema claro/escuro).
- **Motor de PDF:** [pdf-lib](https://github.com/Hopding/pdf-lib) em um *pool* de Web Workers (um por núcleo), para não travar a interface.
- **Senhas, reparo e otimização:** [qpdf](https://github.com/qpdf/qpdf) compilado para WebAssembly.
- **Renderização:** [pdf.js](https://github.com/mozilla/pdf.js), que desenha inclusive as assinaturas.
- **OCR:** [Tesseract.js](https://github.com/naptha/tesseract.js) com modelos de português e inglês empacotados (sem download externo), vários workers em paralelo.
- **Executável:** servidor Go mínimo que embute a pasta `dist/` no binário.

```
src/
  lib/engine/   operações de PDF (workers, qpdf, OCR, renderização)
  lib/tools.ts  definição de todas as ferramentas e suas opções
  lib/components/  interface
desktop/        executável local (Go)
launcher/       Central de Programas (Go) e testes de ponta a ponta
catalog/        lista de programas que a Central lê
scripts/        cópia dos arquivos offline e build dos executáveis
```

Para adicionar uma ferramenta, basta incluir uma entrada em `src/lib/tools.ts`. As opções são declarativas e a interface é gerada automaticamente. Se ela tiver `transform`, passa a poder ser usada como etapa no Fluxo em lote.
