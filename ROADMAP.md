# Roadmap — Worklog for Redmine

Atualizado em 23/12/2026. Versão atual: **v0.16.2**, com nome neutro do produto ([issue #18](https://github.com/cristianworth/worklog-for-redmine/issues/18)), sobre a alternância visual da ordem de datas com envio cronológico ([issue #15](https://github.com/cristianworth/worklog-for-redmine/issues/15)), ocultação de dias e suporte a Redmine e Businessmap. A etapa técnica da P8 está concluída; a avaliação independente por visitante ([#5](https://github.com/cristianworth/worklog-for-redmine/issues/5)) permanece pendente. Histórico no [changelog](CHANGELOG.md), invariantes nas [decisões](docs/project-decisions.md) e detalhes técnicos no [plano](docs/development-plan.md).

## Objetivo e prioridades

A demo deve permitir que um recrutador entenda o problema e experimente editar, salvar e revisar apontamentos em poucos minutos, sem conta, credenciais ou instalação. O modo local continua sendo a aplicação de uso, com seus dados preservados.

Ordem de importância: **isolamento → dados recuperáveis → fluxo completo → apresentação/acessibilidade → qualidade → publicação**. Entregar recortes utilizáveis e conferidos; não ampliar o produto com funcionalidades sem necessidade demonstrada.

## Base entregue

| Versão / etapa | Resultado |
| --- | --- |
| v0.0.0 / P0–P4.2 | Rascunhos em SQLite, período livre, consulta com cache, envios individuais/lotes, recibos e preflight integral |
| v0.1.0 / P5 | Modelo do dia, salvamento separado e cópia independente para dias novos |
| v0.2.0 / P6.1–P6.3 | Seleção de atividades e duração abreviada; catálogo por projeto substituído na v0.4.0 |
| v0.3.0 | Dias recolhíveis e código publicado sob MIT |
| v0.4.0 / P6.4 | Catálogo único, atividade antes do card e migração com backup |
| P7-A / sem nova versão | Acesso substituível completo e build estático isolado; commit `08b78a1` |
| v0.5.0 / P7-A–E | Demo isolada completa, persistência, simulação/recibos, percurso inicial e verificações de entrega |
| v0.6.0 / P8 | Build do subdiretório, CI com deploy condicionado, atalho e documentação de uso/arquitetura/operação |
| v0.6.1 | Visualização de segunda a sexta, dias apropriados recolhidos por padrão e atividades sem códigos nos seletores |
| v0.7.0 | Lançador `.exe` para preparar/iniciar `npm start` e abrir o navegador, mantendo SQLite/configuração locais |
| v0.8.0 | Identidade visual própria, marca/favicon vetoriais e maior distinção entre dias e linhas |
| v0.8.1 | Paleta suave com dois tons alternados nos cabeçalhos |
| v0.8.2 | Paleta azul-verde de intensidade moderada, identidade por dia útil e cores coordenadas em toda a interface |
| v0.8.3 | Paleta Oceano aplicada conforme escolha de Cristian entre cinco alternativas |
| v0.8.4 | Troca para a alternativa Azulejos, conforme nova escolha de Cristian |
| v0.9.0 | Selecionar todos os pendentes salvos do período, atividades alfabéticas, envio do dia no rodapé e progresso/resultado explícitos |
| v0.10.0 | Recolher/expandir pelo cabeçalho do dia e somar tempo à duração com prévia, confirmação e cancelamento |
| v0.10.1 | Soma à direita da duração e sinalização acessível de campos obrigatórios vazios, sem impedir rascunhos incompletos |
| v0.10.2 | Borda discreta nos obrigatórios vazios desde o início e Selecionar todos alinhado à esquerda |
| v0.11.0–v0.12.1 | Dias úteis em ordem decrescente, saldo diário de 8 horas e normalização de lotes |
| v0.13.0 | Exclusão explícita de linhas apropriadas no Redmine e no Worklog com recibo auditável (#7) |
| v0.14.0 | Suporte multi-provedor (Redmine e Businessmap API v2), catálogos isolados por provedor e envio cronológico de lotes (#13) |
| v0.15.0 | Ocultar e restaurar dias não trabalhados com preservação de rascunhos, edições e recibos (#8) |
| v0.16.0 | Alternância visual da ordem de datas (crescente/decrescente) mantendo envio cronológico (#15) |
| v0.16.1 | Nome neutro do produto no título, rodapé e mensagens (#18) |
| v0.16.2 | Correções de vulnerabilidades e reforço da cadeia de dependências e CI |

O cadastro privado tem 15 atividades únicas, sem cópias por projeto. Os dois testes reais anteriores mantiveram o mesmo código em dois projetos, com readback e confirmação visual de Cristian. Não validaram todas as atividades/projetos; suas autorizações estão consumidas.

## P7 — Preparar uma demo utilizável

### A — Isolamento — concluído

Todos os acessos operacionais passam pelo contrato substituível. O build da demo não carrega `.env`, adaptador HTTP, backend ou SQLite. Evidência original de A: 316 testes/22 arquivos, ambos os builds e conferência manual fictícia em 25/10/2026. A simulação completa foi entregue em C. [Contratos e limites](docs/data-access.md).

### B — Exemplos, persistência e recuperação — concluído

- Preparar poucos dias/tarefas fictícios, catálogo único e modelo; datas relativas à primeira visita, preservadas nas visitas seguintes.
- Salvar catálogo, dias e modelo explicitamente no navegador, em um espaço próprio e com formato versionado. Não persistir edições ainda não salvas.
- Manter revisão/conflitos e gravação de todos os dias ou nenhum; identificar limitações entre abas sem prometer uma transação de banco.
- Antecipar **Restaurar exemplos**: confirmação explica o descarte das alterações da demo e afeta somente seus dados, inclusive edições abertas. Não apagar outros dados do navegador.
- Tratar armazenamento bloqueado/cheio, conteúdo inválido e versão desconhecida. Informar limites e preservar o conteúdo anterior até restauração explícita.

**Aceite:** visitante abre uma demo já preenchida, edita/salva/recarrega, mantém os dados e consegue restaurar os exemplos. Sem HTTP ou alteração do modo local; falhas de gravação não aparecem como sucesso.

Implementado em 25/10/2026: três dias, catálogo/modelo e tarefas fictícios; snapshot próprio versionado, salvamento explícito, avisos/recuperação e restauração confirmada dos dados e editores abertos. 326 testes/23 arquivos e builds local/demo aprovados; recarga e cancelamento/restauração conferidos na interface. Limite: revisões entre abas não equivalem a uma transação de banco. [Detalhes](docs/data-access.md).

### C — Envio simulado e recibos — concluído

- Revisão e confirmação simuladas para uma linha, um dia ou várias datas; resultados sempre identificados como simulados.
- Reutilizar regras compartilhadas: validar toda a seleção antes da primeira criação fictícia, preservar revisões, resultados parciais e trava contra duplicação.
- Persistir recibos/lotes da demo no mesmo espaço do visitante. Conferir e reconciliar sem repetir criação; restauração inclui esses resultados.
- Manter status dos cards e distinguir claramente salvar rascunhos de enviar.

**Aceite:** completar o percurso de preenchimento até recibo; tarefa inválida bloqueia o lote inteiro. Recarregar ou repetir confirmação não duplica resultados simulados.

Entregue: recibos individuais e lotes sequenciais, validação integral, resultados parciais e reconciliação sem recriação. Snapshot da demo evoluído para schema 2, preservando dados de B. Web Locks coordenam mutações entre abas quando disponíveis; alternativa informa uso em uma aba. Interrupção nunca retoma automaticamente.

### D — Primeira experiência e acessibilidade — concluído

- Explicar brevemente o problema resolvido e oferecer um percurso sugerido de poucos minutos, sem tutorial obrigatório.
- Destacar o modo demonstração, as tarefas fictícias disponíveis, o salvamento e a restauração; eliminar rótulos temporários de implementação.
- Conferir leitura em tela menor, foco visível, ações por teclado, nomes acessíveis, erros compreensíveis e contraste dos estados.
- Ajustar README com contexto, decisões/trade-offs e instruções rápidas para demo e instalação local; não criar uma segunda aplicação para apresentar o projeto.

**Aceite:** uma pessoa nova entende o propósito e completa o percurso sem explicação no chat, usando mouse ou teclado; o fluxo principal permanece acessível em tela menor.

Entregue e conferido: aviso permanente de simulação, percurso curto, rótulos fictícios, atalho para o conteúdo, foco na restauração, tabelas roláveis pelo teclado e página sem transbordamento a 375px. Percurso executado manualmente com teclado e tela menor; avaliação independente por um visitante continua na P8.

### E — Verificação de entrega — concluído

- Automatizar testes, build local e build demo em CI antes de publicar; manter a barreira que impede backend/API/dados privados no bundle.
- Conferir instalação limpa sem chave, nova visita, recarga, restauração, conflitos e falhas de armazenamento, preservando os dados locais.
- Revisar o artefato distribuível e documentação; escolher a versão da entrega consolidada com Cristian. Sugestão: v0.5.0, sem incremento a cada recorte.

**Aceite:** verificações reproduzíveis passam e as limitações remanescentes estão documentadas. Publicação usa somente o artefato da demo.

342 testes/25 arquivos, builds local/demo e auditoria do artefato aprovados; instalação limpa sem `.env`, chave ou banco conferida. CI definida para repetir os mesmos checks em pushes/PRs. Revisões, quota, corrupção, reset durante trabalho e interrupção cobertos por testes. Cristian aprovou v0.5.0, commit e push em 25/10/2026. A execução remota da CI é conferida após o push; este roadmap não equivale a um deploy.

## P8 — GitHub Pages e conferência pública — etapa técnica concluída

Direção: recrutadores/portfólio e endereço `github.io`, conforme conversa de 25/10/2026. Destino: **https://cristianworth.github.io/worklog-for-redmine/**. [Guia de publicação e recuperação](docs/deployment.md).

1. **Preparar destino:** confirmar Pages e endereço do projeto, configurar o subdiretório dos arquivos e o workflow de publicação do build demo. Conferir o artefato sob esse caminho antes de publicar.
2. **Publicar:** habilitar/publicar no destino autorizado; incluir o endereço no README e no atalho local. Código público e licença MIT já estão resolvidos.
3. **Conferir como visitante:** sessão nova, recarga, restauração, tela menor e caminho direto; conferir versão e disponibilidade real do link.

**Aceite técnico:** demo publicada e percurso conferido sem instalar Node, informar credenciais ou alcançar o backend real. **Avaliação independente pendente:** outra pessoa experimenta a demo e fornece retorno de uso, acompanhado pela [issue #5](https://github.com/cristianworth/worklog-for-redmine/issues/5).

Implementado: `build:pages`/`preview:pages`, auditoria de recursos no subdiretório e workflow que verifica todos os builds antes de enviar somente `dist-demo/`. PRs/forks não publicam no destino original; permissões de publicação ficam no job de deploy. Atalho local e link para código/documentação funcionais. README reorganizado, guias de arquitetura/uso/operação e segurança, material histórico identificado e instruções antigas consolidadas. 346 testes/26 arquivos e os três builds/auditorias aprovados; fluxo sob o caminho de produção conferido manualmente.

**Conferência de 25/10/2026:** Pages ativado pelo painel em sessão autenticada, fonte GitHub Actions e HTTPS obrigatório. [Workflow aprovado com deploy](https://github.com/cristianworth/worklog-for-redmine/actions/runs/40203255383), após repetir somente o job que havia parado antes da ativação. URL pública abriu a v0.6.0 com exemplos; edição/salvamento, simulação de duas datas pelo teclado, recarga, conferência de recibo sem recriação, restauração e navegação pela marca passaram sem erros no console. Nenhum backend ou dado de uso publicado. P8 técnica concluída; avaliação independente por visitante continua como próximo retorno de uso.

## Backlog e acompanhamento

- [Avaliação independente da demo — #5](https://github.com/cristianworth/worklog-for-redmine/issues/5): coletar retorno de uma pessoa visitante sobre o percurso; há um [guia de avaliação](docs/demo-visitor-evaluation-guide.md).
- [Alternar provedor pela interface — #17](https://github.com/cristianworth/worklog-for-redmine/issues/17): os recortes de implementação e testes foram integrados pelos PRs #27, #29, #31 e #33; a issue permanece aberta para acompanhamento.
- [Contrato testável da troca de provedor — #26](https://github.com/cristianworth/worklog-for-redmine/issues/26): acompanhar os critérios do contrato e da matriz de testes; permanece pendente o registro da verificação manual no Worklog.exe, incluindo teclado e viewport estreito.
- [Guardas e invalidação de cache/catálogo — #28](https://github.com/cristianworth/worklog-for-redmine/issues/28): o recorte de backend foi integrado pelo PR #29; a issue permanece aberta para acompanhamento dos critérios de aceite.
- [Seletor, guardas da interface e modo demo — #30](https://github.com/cristianworth/worklog-for-redmine/issues/30): a interface foi integrada pelo PR #31 e testes ponta a ponta pelo #33; permanece pendente registrar a verificação manual no Worklog.exe da alternância Redmine ↔ Businessmap sem reiniciar, navegação por teclado e ausência de transbordamento em viewport estreito.
- [Nome neutro do produto — #18](https://github.com/cristianworth/worklog-for-redmine/issues/18): entregue na v0.16.1 pelo PR #21; issue encerrada.
- [Layout dos cartões e revisão em lote — #19](https://github.com/cristianworth/worklog-for-redmine/issues/19): alterações integradas pelo PR #22; issue encerrada.
- [Rolagem horizontal do atalho Demo pública — #23](https://github.com/cristianworth/worklog-for-redmine/issues/23): correção para telas estreitas no modo local integrada pelo PR #24; issue encerrada.

## Depois da primeira publicação

Coletar observações reais de uso e priorizar correções que impeçam entender ou completar o percurso. A [avaliação independente por visitante — #5](https://github.com/cristianworth/worklog-for-redmine/issues/5) acompanha o roteiro e seu resultado, sem substituir retorno externo por testes técnicos. Usar esse retorno para priorizar melhorias da demo; não adicionar login, análises de uso, domínio próprio ou backend público só para ampliar o portfólio.

## Limites preservados

- **P5.1 — Movimentar status: cancelado.** Não reintroduzir.
- Período livre, sem total semanal obrigatório, cópia automática entre datas ou agendamento do modelo.
- Catálogo único; não duplicar por projeto sem incompatibilidade concreta e decisão específica.
- Banco de uso, recibos e especialmente os dias 19–21/10 permanecem protegidos. Não repetir migração, população, importação ou envios reais anteriores.
- Planilha, VBA, credenciais, bancos, backups e resultados reais ficam fora do Git e da demo. Exemplos são criados do zero.
- Importação ampla, múltiplos modelos, autenticação multiusuário e hospedagem do backend de uso ficam fora deste roteiro.
