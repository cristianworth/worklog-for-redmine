# ADR 001 — Suporte multi-provedor (Redmine e Businessmap) na base principal

- **Data:** 2026-12-03
- **Status:** Aceita (Fases 1 e 2 em andamento)

## Contexto

O Worklog nasceu para preparar, revisar e enviar apontamentos de horas para o Redmine, preservando rascunhos locais em SQLite, catálogo único de atividades, modelo do dia, recibos duráveis, reconciliação somente leitura e uma demo pública estática no GitHub Pages.

Diante da necessidade de apropriar horas também no **Businessmap (API REST v2)**, avaliamos duas alternativas:
1. **Multi-provedor configurável na `master`**: extrair um contrato mínimo no limite externo do backend e plugar adaptadores para Redmine e Businessmap na mesma base.
2. **Branch permanente separada para Businessmap**: congelar a `master` no Redmine e manter o Businessmap em outra branch.

## Decisão

Adotar a **opção 1 (multi-provedor configurável na `master`)**, em fases curtas:

1. **Uma base principal, dois adaptadores:** o fluxo de edição, salvamento, revisão, lotes, recibos, lançador Windows e demo continua único. A mudança de destino fica isolada no limite externo do backend (`src/server/provider.ts`), com `src/server/redmine.ts` e `src/server/businessmap.ts`.
2. **Um provedor ativo por configuração (`.env`):** `WORKLOG_PROVIDER` seleciona `redmine` (padrão, preservando instalações existentes) ou `businessmap`. Não há seletor por linha nem múltiplas contas simultâneas nesta entrega.
3. **Capacidades explícitas:** cada provedor declara o que suporta (`capabilities.remoteDeletion`). No Businessmap, a exclusão remota inicia explicitamente desabilitada (`false`) até validação dedicada de contrato e permissões, evitando promessas falsas ou remoções locais sem confirmação remota.
4. **Isolamento de dados e preservação do histórico:**
   - Recibos históricos do Redmine mantêm seu `scope` original (`sha256([baseUrl, userId])`) e snapshot imutável.
   - O Businessmap usa namespace próprio no `scope` (`sha256(["businessmap", baseUrl, userId])`) e registra `provider: "businessmap"` no snapshot, impedindo colisão de IDs ou operações cruzadas.
   - O catálogo de atividades é isolado por provedor no SQLite: o Redmine preserva a tabela `activity_catalog` existente e outros provedores usam `provider_activity_catalogs`, impedindo que códigos de um serviço contaminem o outro.
5. **Rotas neutras sem redirecionamento silencioso:** a interface local usa `/api/provider/*`. As rotas legadas `/api/redmine/*` continuam respondendo apenas quando o provedor ativo é `redmine`; caso contrário, retornam `409 Conflict` para impedir que um consumidor nominalmente Redmine acione outro provedor silenciosamente.
6. **Semântica fiel de duração, limites e falhas:**
   - Rascunhos continuam em minutos inteiros; o adaptador Businessmap converte para segundos (`minutes * 60`) no envio e valida limites (ex.: comentário até 1000 caracteres e duração > 0 quando exigido pela API) sem truncar ou arredondar silenciosamente.
   - Falhas de transporte/timeout após disparo de `POST` permanecem `uncertain` e exigem conferência/reconciliação por leitura, nunca repetição automática cega.
7. **Portfólio e demo preservados:** o nome do repositório e o endereço atual do GitHub Pages permanecem intactos nesta etapa. A demo estática continua isolada, sem rede corporativa ou credenciais, e nenhuma URL privada, chave ou dado real entra no repositório.

## Consequências

- **Positivas:** evita divergência de manutenção entre branches; preserva 100% do histórico local do Redmine no mesmo SQLite; mantém a demo e o lançador sincronizados com a evolução real da aplicação.
- **Trade-offs:** exige manter testes de contrato para ambos os provedores e tratar diferenças de capacidade (como exclusão remota e categorias globais vs. por projeto) de forma explícita na interface e na API local.
