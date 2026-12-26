# Uso local

Requisitos e instalação estão no [README](../README.md). A aplicação serve em `http://127.0.0.1:3000`; desenvolvimento e execução compilada usam a mesma porta, então encerre um antes de iniciar o outro. `PORT` permite escolher outra porta.

No Windows, o [Worklog.exe](windows-launcher.md) prepara dependências/build quando necessário, inicia com `npm start` e abre o navegador na porta efetiva. Mantenha o executável junto de `package.json`; a janela dele controla o serviço, e a interface de trabalho continua no navegador. O banco existente permanece no mesmo lugar.

## Dados e conexão

Uma instalação nova começa sem exemplos e com catálogo vazio. O Node abre `data/worklog.sqlite`, criando o arquivo somente se necessário. Reiniciar reutiliza os dados. O período, os dias ocultos e a ordem de exibição das datas são preferências do navegador (separadas da demo); rascunhos, modelo, catálogo e recibos ficam no SQLite. Faça backup com o serviço parado e preserve os recibos junto dos rascunhos. Não troque o banco por uma cópia antiga enquanto a aplicação estiver aberta.

### Cópia e recuperação isolada do SQLite

Ao trocar de máquina ou recuperar uma instalação local, copie o arquivo `data/worklog.sqlite` apenas depois de **parar o serviço** (ou fechar o store / gerar um backup consistente): copiar somente o `.sqlite` com o processo em execução pode perder dados gravados em arquivos WAL/SHM pendentes.

Antes de apontar o serviço para uma cópia candidata, valide o arquivo em modo somente leitura — `openDraftStore` abre o banco em leitura/escrita e cria tabelas se não existirem, então um caminho ausente ou errado criaria silenciosamente um banco vazio:

1. Confirme que o arquivo existe e tem tamanho maior que zero.
2. Abra o arquivo em modo somente leitura (`readOnly: true`) e execute `PRAGMA quick_check`, exigindo retorno `ok`.
3. Verifique a presença das tabelas principais (`draft_days`, `day_template`, `activity_catalog`, `submission_records` e `submission_batches`).
4. Confira a data da cópia antes de retomar o uso: uma cópia antiga pode não conter recibos recentes e levar a reenvio duplicado.
5. Mantenha a primeira abertura de conferência isolada dos provedores remotos (sem credenciais ou disparo de envio) até confirmar rascunhos, modelo, catálogo, recibos e lotes interrompidos.

Para consultar e enviar horas, copie `.env.example` para `.env`. Por padrão (`WORKLOG_PROVIDER=redmine`), preencha `REDMINE_URL` (HTTPS, preservando eventual subdiretório) e `REDMINE_API_KEY`, se necessário. Para usar o **Businessmap (API REST v2)**, defina `WORKLOG_PROVIDER=businessmap`, `BUSINESSMAP_URL` (HTTPS da sua conta) e `BUSINESSMAP_API_KEY`. Reinicie após editar: variáveis do processo prevalecem sobre `.env`. A chave só é lida pelo backend; nunca use variáveis `VITE_` para credenciais.

Cada provedor mantém seu próprio catálogo de atividades no SQLite e recibos isolados por provedor, instância e conta (`scope`), preservando lançamentos históricos do Redmine sem colisão. No Businessmap, a duração em minutos é convertida para segundos no envio, observações são validadas até 1000 caracteres sem truncamento silencioso e a exclusão remota permanece desabilitada nesta versão. [ADR 001 — Multi-provedor](adr-001-multi-provider.md).

Abra **Configurações → Testar acesso à API**. O teste lê somente a conta atual; não registra horas. O login do navegador não autentica o Node. Certificados são validados por padrão; a exceção opcional é restrita à origem configurada, aparece na interface e reduz a garantia de identidade do servidor. Não ative uma exceção global de TLS. [Detalhes e diagnóstico](redmine-access.md).

## Catálogo e preenchimento

Em **Configurações → Atividades**, cadastre nome/código uma vez para a instância e use **Salvar catálogo**. Nomes e códigos são únicos, sem projeto. Não há importação automática nem descoberta de códigos. A [API de enumerações do Redmine](https://www.redmine.org/projects/redmine/wiki/Rest_Enumerations) lista os códigos; a criação continua sujeita às permissões remotas.

Selecione **De** e **Até**, ou **Até hoje** para acompanhar a data atual. Datas incompletas/invertidas preservam a última visualização válida. Adicione linhas, escolha atividade, informe tarefa e saia do campo para consultar assunto/status/projeto. O ícone de cópia copia somente o código; o navegador pode limitar a área de transferência.

A visualização mostra somente segunda a sexta dentro do intervalo, por padrão em ordem **Decrescente** (mais recentes primeiro), podendo ser alternada para **Crescente** (mais antigas primeiro) em **Ordem das datas** sem perder rascunhos não salvos, seleção ou recolhimento. Sábados/domingos já salvos continuam no banco, sem exclusão ou migração; um período só de fim de semana mostra um aviso. A seleção de atividades nos dias/modelo exibe apenas o nome. Os códigos continuam no catálogo, nos recibos e na revisão do envio.

Use `30`/`030` para 30 minutos, `130` para 1h30 ou `01:30`. `90`, `160`, sinais, decimais e segundos são inválidos; não há arredondamento. Linhas incompletas podem ser salvas como rascunho. Total diário inclui todos os rascunhos; uma duração malformada exige correção/limpeza antes de salvar.

Campos obrigatórios ainda vazios já têm uma borda discreta de 1 px em vermelho suave, sem mudar o fundo antes da interação. Preencher remove essa indicação. **Selecionar todos** fica alinhado à margem esquerda dos dias e mantém a seleção apenas dos pendentes salvos no período visível.

Tarefa, duração, atividade e observação são obrigatórias para enviar. Ao sair de um desses campos vazio (inclusive só com espaços), ele recebe borda/fundo vermelho suave e uma mensagem explicativa. Preencher remove o aviso imediatamente; `00:00` conta como duração informada, sem impor um mínimo novo. **Enviar dia** também sinaliza os campos faltantes antes de abrir a revisão. Os avisos não impedem salvar rascunhos incompletos, não alteram revisões/dados e não liberam edição de recibos protegidos.

Para acrescentar tempo, clique no **+** verde à direita da duração. Digite o acréscimo em **Tempo a somar**, confira **Novo total** e pressione **Enter** ou **Somar**. Por exemplo, `01:00` + `030` resulta em `01:30`. **Esc**, o × ou clicar novamente no + cancela sem alterar o valor. Uma duração vazia parte de zero; uma duração atual inválida precisa ser corrigida antes. Digitar diretamente no campo principal continua substituindo o valor. A soma altera só o rascunho: ainda é necessário salvar. Recibos protegidos não permitem somar tempo.

**Salvar rascunhos** grava todos os dias alterados, inclusive fora do período visível. Catálogo e modelo salvam separadamente. Recolher um dia preserva edições e seleções. **Modelo do dia** permite iniciar uma data ainda não tocada com uma cópia independente; nunca substitui um dia existente, inclusive um dia salvo vazio. [Guia do modelo](day-template.md).

Dias totalmente apropriados iniciam com tarefas recolhidas. Dias vazios, parcialmente apropriados, pendentes ou a conferir ficam abertos. Clique em qualquer área livre do cabeçalho para alternar; a seta continua disponível por teclado. Selecionar texto ou clicar nos botões não dispara a alternância do cabeçalho. Expandir/recolher manualmente prevalece enquanto a página estiver aberta; recarregar reaplica o padrão. Adicionar linha expande o dia e leva o foco à tarefa nova.

## Remover uma linha apropriada

Salve as alterações do dia, clique em **Remover linha** e confira tarefa, data e duração. **Excluir do Redmine e do Worklog** exclui o lançamento de horas e remove a linha local após confirmação remota; a tarefa/card e o recibo de auditoria são preservados. Cancelar não altera dados. Falha ou incerteza mantém a linha protegida: use **Ver resultado → Conferir exclusão**, sem repetir automaticamente a operação. No Businessmap, a exclusão remota fica desabilitada até validação dedicada de permissões e contrato; os recibos permanecem protegidos. [Limites, histórico e recuperação](time-entry-deletion.md).

## Envio e recuperação

1. Salve os dias. Escolha **Enviar dia** ou marque linhas/dias e use **Enviar selecionados**. Uma linha também usa a revisão de lote; o limite é 100 linhas por seleção.
2. Confira datas, tarefas/projetos, durações, observações e atividades/códigos. Preparar a revisão não envia horas. Resolver um impedimento requer nova revisão.
3. Confirme explicitamente. A revisão expira em 15 minutos e alterações de revisão/contexto a invalidam. Toda a seleção é validada antes da primeira criação, sem depender do cache de preenchimento.
4. As datas aparecem na revisão e no acompanhamento conforme a **Ordem das datas** escolhida na tela, mas o lote é executado sequencialmente sempre em ordem cronológica crescente (do dia mais antigo para o mais recente, preservando a ordem das linhas de cada dia) e para na primeira falha. Resultados anteriores ficam preservados; equivalentes não são criados novamente. Status dos cards não muda.
5. Fechar a janela não cancela trabalho aceito. Reabra por **Envios recentes neste período → Ver lote** (a barra mantém os lotes por ordem de criação e o diálogo agrupa as datas conforme a preferência visual ativa, sem alterar o registro salvo). Reiniciar o serviço não retoma automaticamente as linhas restantes.
6. Para resultado incerto, use **Ver resultado** e a ação de conferência/reconciliação. Ela lê sem reenviar. Confirmados, existentes, iniciados e incertos permanecem protegidos, mesmo se uma leitura posterior não encontrar o lançamento.

Se outra aba salvar antes, o conflito preserva suas edições. Copie o que precisa, descarte/recarregue pelo fluxo da tela e reaplique conscientemente; não apague recibos para liberar um reenvio. Catálogo/modelo mantêm alterações ao fechar o painel. Recarregar/sair avisa sobre edições pendentes.

## Atualização de bancos antigos

A v0.4.0 substituiu o catálogo por projeto por uma lista única. Ao iniciar com o formato antigo, a migração faz backup consistente em `backups/`, consolida apenas nomes/códigos equivalentes e incrementa a revisão. Conflitos abortam sem escolher um código silenciosamente: resolva-os na versão anterior antes de atualizar. Não use uma versão antiga contra o banco convertido; preserve o backup. Dias, modelo e códigos dos recibos anteriores não são reescritos. Páginas antigas devem recarregar antes de salvar.

## Demo e problemas comuns

**Abrir demonstração** abre o [site público](https://cristianworth.github.io/worklog-for-redmine/) em outra aba, usando dados fictícios próprios. A demo não importa sua instalação nem acessa o SQLite.

| Sintoma | Conferência inicial |
| --- | --- |
| Porta ocupada | Encerre o outro modo ou escolha `PORT` |
| Chave/endereço alterado sem efeito | Reinicie o Node e confira variáveis do processo |
| Erro de autenticação/permissão | Confira acesso da conta à API/tarefa; não trate 404 como prova de inexistência |
| Atividade antiga sem correspondência | Preserve o texto e ajuste pelo catálogo; não altere IDs históricos de recibos |
| Resultado incerto | Confira por leitura; não repita criação nem remova o recibo |

Relatos públicos devem usar exemplos fictícios e indicar versão/modo. Não inclua banco, `.env`, chave, servidor privado ou descrições reais. [Contribuição](../CONTRIBUTING.md) e [segurança](../SECURITY.md).
