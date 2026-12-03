# Exportação CSV dos apontamentos

**Exportar CSV**, no painel **Período de trabalho**, baixa um arquivo local com os apontamentos **salvos** do período exibido, para abrir em planilhas, scripts ou aplicações de IA. A ação é explícita: nada é exportado, enviado ou copiado até o clique. O arquivo é gerado no navegador a partir da mesma leitura do banco local ou da demo usada pela tela; não há chamada ao Redmine, a serviços externos ou a modelos de IA, e a operação não altera dias, recibos nem o estado de envio.

## Formato

- **CSV em UTF-8, sem BOM**, nome `worklog-AAAA-MM-DD_AAAA-MM-DD.csv` (início e fim do período exibido, tipo `text/csv`).
- Delimitador de campo: vírgula. Separador de registro: CRLF (`\r\n`); o arquivo termina com CRLF.
- Primeira linha: cabeçalhos abaixo, sempre presentes. Uma linha por apontamento salvo, ordenada por data crescente e, no mesmo dia, pela ordem salva (a tela mostra o mais recente primeiro).
- Escape (no estilo RFC 4180): um campo que contém vírgula, `\r`, `\n` ou `"` vem entre aspas duplas, com `"` interno dobrado (`""`). Os demais campos não têm aspas. Quebras de linha e Unicode dentro de comentários são preservados sem normalização (uma quebra dentro de aspas pode ser `\n` ou `\r\n`, como digitada); leia o arquivo como UTF-8 com um leitor CSV padrão (por exemplo `csv.reader` em Python ou `read_csv` no pandas, com `newline=""` ao abrir o arquivo em Python). Uma tabulação num campo é preservada como está.
- Valores que começam com `=`, `+`, `-` ou `@` não são alterados. Se abrir o arquivo em uma planilha, trate-o como texto.

| Coluna | Conteúdo |
| --- | --- |
| `date` | Data do dia, `AAAA-MM-DD`. |
| `issue` | Número da tarefa como salvo (texto); pode estar vazio em rascunhos incompletos. |
| `duration_minutes` | Duração em **minutos inteiros** (`0` é uma duração informada). Vazio quando a duração ainda não foi informada. |
| `duration` | A mesma duração em `HH:MM` (horas podem passar de 99); vazio quando não informada. |
| `activity` | Texto da atividade como salvo na linha. |
| `activity_id` | Código da atividade no catálogo único, quando o nome salvo corresponde a uma atividade; vazio caso contrário. |
| `comment` | Observação como salva. |

Ficam fora: credenciais, configuração, recibos, situação de envio, dados do Redmine e identificadores internos de linha. Os nomes e a ordem das colunas são o contrato; mudá-los exige nova versão e atualização deste guia.

## Período, vazio e edições pendentes

- O período é o intervalo exibido (**De**/**Até** ou **Até hoje**), não o conteúdo digitado ainda não aplicado. Os dados são lidos de novo no momento do clique, portanto contêm apenas o que está salvo. Sábados e domingos já salvos entram se estiverem no intervalo.
- Edições ainda não salvas, linhas novas não salvas e dias alterados só na tela **não** entram. A tela informa quantos dias do período têm edições fora do arquivo; salve antes de exportar para incluí-las. Dias recolhidos na tela continuam exportados, pois a exportação lê os dados salvos, não a apresentação.
- Período sem apontamentos salvos gera um arquivo só com a linha de cabeçalhos, e a tela informa isso.
- Em caso de falha de leitura, nenhum arquivo é gerado e a tela mostra o erro.

## Demo e modo local

Cada modo usa o seu acesso a dados. Na demo, o arquivo contém só os exemplos fictícios e as edições salvas no navegador; nunca consulta a API local, o SQLite ou o Redmine. No modo local, usa o banco local. Arquivos exportados contêm descrições reais do seu uso; guarde e compartilhe com o cuidado devido.

## Verificação

`src/shared/worklog-export.test.ts` cobre cabeçalho/período vazio, dois períodos, pendência fora do arquivo, ausência de HTTP e de mudança de estado e *round-trip* por um leitor independente com vírgula, aspas, CR/LF e Unicode. O download pelo fluxo normal é verificado no navegador com a demo (`npm run build:demo` e `npm run preview:demo`).
