# PokéFichário Pro — Fusão Soberana (`v2.1.0`)

Pasta dedicada da **Fusão Soberana** dentro de `Central_PokeFichario_TCG/Fusao_Soberana_PokeFichario_Pro` — unindo 100% do motor estático/offline soberano (`23.372` cartas em `IndexedDB`, Álbum de Figurinhas `3×3`, PWA `sw.js v4`, `AuthGate` e compatibilidade direta com GitHub Pages) às `14` melhorias de domínio, integridade, acessibilidade, câmera e `40` testes automatizados, com **zero dependências ou artefatos externos de terceiros**.

## Destaques da Fusão Soberana `v2.1.0`

1. **Integridade Canônica da Coleção & Backups (`collection.ts` + `CollectionContext.tsx`)**:
   - Chave composta `[shelf, game, language, card.id, variant, condition]` separando cópias `NM`, `LP`, `Graduada` e estantes distintas sem sobrescrever estados.
   - Salvamento síncrono confirmado antes de notificar a tela (`commit`), sincronização em tempo real entre abas (`storage` event) e banner não-destrutivo de recuperação (`pokefichario-recuperacao.json`) caso o `localStorage` seja corrompido externamente.
   - `parseCollectionImport` atômico (rejeita arquivo inteiro se houver registro inválido, limite de `20 MB` / `50.000` itens) e `mergeCollections` idempotente (`Math.max`, reimportar o mesmo backup não multiplica quantidades).
   - `exportCollectionCsv` de `12` colunas (`Referência R$`, `Total referência R$`, `Preço pedido R$`) protegido contra injeção de fórmulas em planilhas (`=HYPERLINK`, `+`, `-`, `@`).
2. **Preços Estritos por Variante & Câmbio Honesto Client-Side (`pricing.ts`)**:
   - `readCardmarket` e `readTcgplayer` respeitam estritamente a variante consultada (`normal`, `holo`, `reverse`, `firstEdition`) sem misturar preços entre versões incompatíveis.
   - Consulta direta client-side HTTPS à `AwesomeAPI` (`AbortSignal.timeout(12000)`), sem depender de servidor SSR; quando offline e sem cache válido, exibe a moeda original (`EUR`/`USD`) sem inventar taxas fixas.
3. **Índice Visual Offline de `23.372` Cartas + Scanner Blindado (`Scanner.tsx`, `visual-index.ts`, `vision.ts`, `ocr.ts`)**:
   - Índice binário real `client/public/data/pokemon-art-index.bin.gz` (`5,40 MB`) + `pokemon-art-meta.json.gz` (`283 KB`) persistido em `IndexedDB` (`Offline OK`).
   - Ciclo de vida da câmera protegido por `cameraRequestRef` (encerra trilhas `MediaStream` pendentes ao desmontar ou trocar câmera) e trava `scanningRef` contra leituras concorrentes.
   - Card de correspondência exata com **ambas** as opções: `Guardar direto no Fichário` (fluxo rápido 1-clique) e `Revisar versão & cotações`.
4. **Álbum de Figurinhas Pokémon & Folhas `3×3` Exatas (`album.ts` + `Sets.tsx` + `tcg.ts`)**:
   - Posse verificada pelo ID canônico exato da carta (`sv1-54` nunca marca `sv1-54a`) e normalização alfanumérica fiel (`TG05 → TG5`, `054a → 54A`).
   - Painel *Meus Álbuns em Andamento*, efeito figurinha colada × espaço P&B numerado, `+ Colar` com 1 toque e visualização em `Folhas 3×3 (9 Bolsos)`.
5. **Nova Rota `/melhorias` & PWA Completo (`Improvements.tsx`, `manifest.webmanifest`, `sw.js v4`)**:
   - Página de transparência e auditoria técnica integrada ao menu principal + ícones `icon-192.png`, `icon-512.png` e `apple-touch-icon.png` com caminhos relativos (`./`) compatíveis com subdiretório do GitHub Pages.

## Como executar localmente

- Clique duas vezes em `ABRIR_FUSAO_SOBERANA.bat` (porta `5180`), ou rode no terminal:
  ```bash
  cd Central_PokeFichario_TCG/Fusao_Soberana_PokeFichario_Pro
  npm run dev
  ```
- Validação técnica completa (`40/40` testes):
  ```bash
  npm run check
  npm test
  npm run build
  ```
