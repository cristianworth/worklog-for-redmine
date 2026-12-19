# Guia de avaliação independente da demo pública

Este guia orienta a coleta de avaliação independente por visitante ou recrutador na demo pública do **Worklog for Redmine** (`https://cristianworth.github.io/worklog-for-redmine/`), em apoio à [Issue #5](https://github.com/cristianworth/worklog-for-redmine/issues/5).

## Propósito e escopo

- **Objetivo:** registrar como uma pessoa nova entende o propósito do produto e executa o fluxo principal na demo pública, identificando pontos de atrito reais de clareza e uso.
- **Distinção de testes técnicos:** esta avaliação mede experiência de uso externo; não substitui nem repete testes automatizados, builds ou a [conferência técnica de entrega](deployment.md#conferência-de-uma-entrega).
- **Limites explícitos:**
  - Não autoriza contatar terceiros de forma automatizada ou não combinada.
  - Não executa envios reais para Redmine ou Businessmap.
  - Não altera o produto nem inventa funcionalidades fora do escopo atual.
  - Não promete auditoria integral de acessibilidade (WCAG); observa apenas navegação básica por teclado e legibilidade em tela menor.

## Pré-requisitos (ambiente zero)

Para participar da avaliação, o visitante **não precisa**:

- Instalar Node.js ou clonar o repositório.
- Criar conta ou informar usuário, senha ou chave de API.
- Alcançar um servidor backend ou instância real do Redmine.

Basta abrir **https://cristianworth.github.io/worklog-for-redmine/** em um navegador moderno. Todos os dados ficam apenas no armazenamento local do próprio navegador.

## Roteiro reproduzível passo a passo

Baseado no [roteiro rápido do README](../README.md#try-it-in-a-few-minutes):

1. **Compreensão inicial:** ao abrir a página, observar os três dias de exemplo e verificar se fica claro para que serve a ferramenta e que os dados são fictícios.
2. **Edição de exemplos fictícios:** editar um dos três dias de exemplo (IDs de tarefa fictícios: **9001**, **9004**, **9007**), alterando duração, atividade ou comentário.
3. **Salvar rascunhos:** acionar **Salvar rascunhos** para persistir as alterações no navegador.
4. **Simular após revisão e confirmação:**
   - Escolher **Simular dia** abaixo das tarefas do dia editado, **ou** usar **Selecionar todos** para linhas pendentes salvas no período visível e acionar **Simular selecionados**.
   - Conferir a tela de revisão e confirmar a simulação.
5. **Conferir recibo:** verificar se os resultados aparecem marcados como **Simulado** e abrir **Ver resultado** para inspecionar o recibo salvo sem gerar novo envio.
6. **Recarregar a página:** recarregar o navegador e confirmar que as alterações salvas e os recibos simulados permanecem preservados.
7. **Restaurar exemplos:** acionar **Restaurar exemplos**, confirmar o aviso antes de descartar os dados da demo e verificar se os exemplos iniciais retornam.

## Critérios de clareza e UX

Durante ou logo após o roteiro, observar objetivamente:

- **Compreensão:** a pessoa entende o propósito da ferramenta, a diferença entre salvar rascunho e simular envio, e que nada vai para um Redmine real?
- **Navegação por teclado:** é possível percorrer campos, botões de expandir/recolher dias, seleção e confirmação usando `Tab`, `Shift+Tab`, `Enter` e `Espaço`, com foco visível?
- **Tela menor / viewport estreita:** em janela reduzida ou celular, textos, datas, totais, campos e botões continuam legíveis e utilizáveis sem quebras que impeçam o fluxo?
- **Pontos de atrito:** algum rótulo, mensagem de validação, estado recolhido/expandido ou passo da revisão gerou dúvida ou hesitação?

## Formulário estruturado de coleta (sem dados pessoais)

Preencher uma cópia deste bloco por avaliação, **sem incluir nome, e-mail, empresa ou qualquer dado pessoal**:

```markdown
### Registro de avaliação independente (Issue #5)

- **Navegador e sistema:** (ex.: Chrome 130 / Windows 11, Safari / iOS)
- **Viewport aproximada:** (ex.: 1366x768 desktop, 390x844 mobile)
- **Fluxo concluído sem ajuda?** (Sim / Parcialmente / Não)

#### Observações concretas
- **Compreensão:**
- **Teclado:**
- **Tela menor:**
- **Pontos de atrito / dúvidas:**

#### Priorização sugerida (se houver problemas observados)
- (Listar apenas problemas observados; não inventar funcionalidades.)
```

## Critérios de aceite para encerrar a Issue #5

A Issue #5 pode ser encerrada quando:

1. Houver registro de avaliação independente seguindo o roteiro acima, confirmando que uma pessoa nova entende o propósito e consegue editar exemplos fictícios, salvar, simular após revisão/confirmação, conferir recibo, recarregar e restaurar exemplos.
2. O registro confirmar que não foi necessário instalar Node, criar conta, informar credenciais ou alcançar backend/Redmine real.
3. Navegador/viewport e observações concretas sobre compreensão, teclado e tela menor estiverem registrados sem dados pessoais.
4. Eventuais correções decorrentes forem priorizadas a partir dos problemas observados, mantendo a distinção entre feedback externo e testes técnicos.
