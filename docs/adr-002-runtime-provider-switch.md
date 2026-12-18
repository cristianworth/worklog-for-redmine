# ADR 002 — Alternância do provedor ativo em tempo de execução pela interface (Redmine e Businessmap)

- **Data:** 2026-12-17
- **Status:** Proposta (Issue #17)
- **Relacionado:** [ADR 001](adr-001-multi-provider.md), Issue #17

## Contexto

O [ADR 001](adr-001-multi-provider.md) estabeleceu o suporte multi-provedor na base principal com dois adaptadores (`src/server/redmine.ts` e `src/server/businessmap.ts`) sob o contrato `TimeTrackingProvider` (`src/server/provider.ts`). Atualmente, porém, `src/server/index.ts` chama `createProviderFromEnv(process.env, ...)` uma única vez na inicialização do servidor e injeta essa instância fixa em `createApp(store, provider, ...)`.

Para alternar entre **Redmine** e **Businessmap**, o usuário precisa editar `WORKLOG_PROVIDER` no arquivo `.env` e reiniciar o processo Node. Quando o uso diário exige consultar ou encerrar pendências no Redmine legado e apontar horas no Businessmap — especialmente ao executar a aplicação pelo lançador Windows (`Worklog.exe`) —, depender de edição manual de arquivo e reinício do servidor reduz a praticidade e interrompe o fluxo de trabalho.

Esta ADR define a arquitetura para permitir a troca do provedor ativo pela interface (**Configurações**), mantendo todas as credenciais exclusivamente no `.env` do processo Node.

## Decisão

Adotar a **alternância em tempo de execução no backend local** com preferência persistida em SQLite e exposição mínima de metadados para a interface:

### 1. Resolução dinâmica no backend e persistência local

1. **Substituição da instância única fixa:** `src/server/index.ts` e `createApp` (`src/server/app.ts`) passam a receber um resolvedor/registro dinâmico de provedores construído a partir de `process.env`, em vez de uma única instância estática de `TimeTrackingProvider`.
2. **Serviços orientados ao provedor ativo:** rotas e serviços que dependem do provedor (`/api/provider/*`, rotas legadas `/api/redmine/*`, `/api/activities`, `createIssueLookup`, `createSubmissionService`, `createDeletionService` e `createBatchService`) passam a consultar o provedor ativo no momento da operação, garantindo que uma mesma requisição ou lote em curso não troque de adaptador no meio da execução.
3. **Preferência persistida no SQLite:** a escolha do provedor ativo (`"redmine" | "businessmap"`) é salva no banco local `data/worklog.sqlite` (gerenciado por `openDraftStore` em `src/server/storage.ts`).
4. **Fallback para `.env`:** quando não houver preferência salva no SQLite, o backend utiliza `WORKLOG_PROVIDER` do `.env` via `readProviderId` (mantendo `"redmine"` como padrão para instalações existentes).
5. **Endpoint de alternância:** expor operação local sob `/api/provider/*` (ex.: `PUT /api/provider` ou `POST /api/provider/active`) para alterar o provedor ativo, validando o identificador (`"redmine" | "businessmap"`) e retornando o novo `ConnectionStatus`.
6. **Rotas legadas `/api/redmine/*`:** continuam respondendo apenas quando o provedor ativo no momento é `"redmine"`, retornando `409 Conflict` quando o provedor ativo for `"businessmap"` — comportamento agora dinâmico conforme o estado atual.

### 2. Contrato de segurança das credenciais

1. **Segredos exclusivamente no Node:** URLs privadas, chaves de API, segredos e exceções de certificado (`REDMINE_*`, `BUSINESSMAP_*`, `REDMINE_ALLOW_INVALID_CERTIFICATE`) permanecem estritamente no `.env` e na memória do processo Node. Nenhum valor sensível pode ser enviado ao navegador, registrado em logs ou salvo no estado do cliente.
2. **Metadados públicos para a UI:** `GET /api/provider/status` (e `ConnectionStatus` em `src/client/data-access.ts`) expõe apenas:
   - o provedor ativo (`provider`, `providerLabel`, `capabilities`);
   - seu estado não sensível (`configured`, `hasApiKey`, `certificateException` booleano);
   - a lista de provedores disponíveis/configurados no ambiente (ex.: `availableProviders` com `id`, `label`, `configured` e `capabilities`), sem URLs ou credenciais.
3. **Provedor não configurado:** se o usuário selecionar um provedor cujas variáveis no `.env` estejam ausentes ou inválidas, o backend utiliza `createMisconfiguredProvider`, preservando o acesso aos rascunhos locais e exibindo em **Configurações** que a configuração do ambiente está incompleta para operações remotas.

### 3. Guardas de concorrência

A troca de provedor ativo deve ser bloqueada no backend com `409 Conflict` (e refletida na UI com controle desabilitado e explicação clara) sempre que houver:

1. **Lote ou envio em andamento:** qualquer registro em estado `sending` no SQLite ou execução ativa em `batchService.isRunning()`.
2. **Revisão aberta ou pendente:** revisão de envio individual ou em lote aberta na interface ou aguardando confirmação.
3. **Operação remota ou escrita em curso:** requisições ativas de verificação (`/api/provider/check`), consulta de tarefa/card (`/api/provider/issues/:id`), envio, verificação, reconciliação, exclusão remota, recuperação de exclusão ou gravações concorrentes (`activeWrites`).

### 4. Invalidação de cache, catálogos e estado na troca

Após uma troca bem-sucedida de provedor:

1. **Catálogo de atividades:** a interface recarrega imediatamente `/api/activities`, que no backend lê a tabela correspondente ao provedor ativo (`activity_catalog` para Redmine e `provider_activity_catalogs` para Businessmap), preservando o isolamento definido no [ADR 001](adr-001-multi-provider.md). Caso haja edições não salvas no editor de catálogo em **Configurações**, a interface deve exigir salvar ou descartar antes de concluir a troca.
2. **Status e capacidades:** atualizar `ConnectionStatus` na UI (`provider`, `providerLabel`, `capabilities.remoteDeletion`, `configured`, `hasApiKey`, `certificateException`) para que rótulos e ações como exclusão remota reflitam imediatamente o provedor ativo.
3. **Invalidação de revisões e cache de lookup:** invalidar qualquer revisão pendente e limpar o cache de consulta de tarefas/cards tanto no servidor (`createIssueLookup` em `src/server/issue-lookup.ts`) quanto no cliente, pois IDs de *issue* no Redmine não correspondem a IDs de *card* no Businessmap.
4. **Preservação de rascunhos e recibos:** rascunhos locais e recibos imutáveis já persistidos no SQLite permanecem intactos e isolados por `provider` e `scope` (`sha256`), sem migração ou sobrescrita.

### 5. Modo Demo estático

No **Modo Demo estático** (`createDemoDataAccess` / `createBrowserDemoDataAccess` em `src/client/demo-data-access.ts`, com `WorklogDataAccess.mode === "demo"`):

- O seletor de provedor permanece **oculto** na tela de **Configurações**, mantendo apenas o conjunto único de dados fictícios do Redmine já existente.
- **Justificativa:** a demo estática publicada no GitHub Pages roda integralmente no navegador, sem backend Node nem `.env`. Simular dois provedores independentes e troca de catálogos no estado do navegador adicionaria complexidade sem exercitar o contrato real de credenciais no `.env` que motiva a issue #17. O contrato `WorklogDataAccess` pode manter a troca opcional (ou condicionada a `mode === "local"`), garantindo isolamento total da demo sem chamadas HTTP.

### 6. Critérios de aceite verificáveis e escopo de testes futuros

Quando a implementação for executada, deverão ser verificados:

1. **Persistência e fallback:** troca de provedor persiste no SQLite entre reinicializações do servidor; na ausência de preferência salva, respeita `WORKLOG_PROVIDER` do `.env` (padrão `"redmine"`).
2. **Segurança:** respostas de `/api/provider/status` e do endpoint de troca não contêm URLs, chaves, tokens ou detalhes de certificado de `REDMINE_*` / `BUSINESSMAP_*`.
3. **Roteamento e isolamento de catálogo:** após alternar para `businessmap`, `/api/activities` lê/grava em `provider_activity_catalogs`, `capabilities.remoteDeletion` reflete `false`, e `/api/redmine/*` responde `409 Conflict`; ao voltar para `redmine`, lê/grava em `activity_catalog` e `/api/redmine/*` volta a responder.
4. **Guardas de concorrência:** tentativa de troca durante `sending`, `batchService.isRunning()` ou operação remota ativa retorna `409 Conflict` e mantém o provedor anterior intacto.
5. **Invalidação de caches:** troca limpa o cache de `createIssueLookup` e invalida revisões pendentes na UI, evitando reaproveitamento de títulos/projetos entre Redmine e Businessmap.
6. **Modo Demo:** em `mode === "demo"`, o seletor não é exibido em **Configurações** e nenhuma requisição de rede é disparada.
7. **Escopo de testes futuros:** testes unitários e de integração em Vitest cobrindo `storage`, resolvedor dinâmico de provedores, rotas de `app` (`/api/provider/*`, `/api/redmine/*`, `/api/activities`), invalidação de `issue-lookup` e renderização/fluxo de `RedmineSettings` (local e demo), além de verificação manual com `Worklog.exe`, navegação por teclado e viewport estreito.

## Consequências

- **Positivas:** elimina a necessidade de editar `.env` e reiniciar o servidor (inclusive via `Worklog.exe`) para alternar entre Redmine e Businessmap; preserva o isolamento de credenciais no Node e o histórico de recibos/catálogos no SQLite; mantém a demo estática simples e isolada.
- **Trade-offs:** exige cuidado extra com estado em memória no backend (como o cache de `issue-lookup` e o rastreamento de operações ativas) e na UI (revisões abertas e edições pendentes no catálogo) para impedir vazamento de contexto entre provedores durante a troca.
