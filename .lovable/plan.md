# Dashboard: receita que entrou e despesa que saiu

## Objetivo
Deixar evidente, logo no início do dashboard: **quanto já entrou de receita, quanto já saiu de despesa e a diferença entre os dois**, dentro do período selecionado.

## Mudanças propostas
1. Colocar três destaques acima dos indicadores de gestão:
   - **Receita recebida — Já entrou:** valor em verde.
   - **Despesa paga — Já saiu:** valor em vermelho.
   - **Resultado de caixa do período:** entradas menos saídas, com cor conforme o resultado. Não chamar de saldo bancário.
2. Dar prioridade visual aos valores: números grandes, títulos simples, ícones de entrada/saída e identificação do período. Em telas menores, organizar os destaques sem cortar os valores.
3. Separar os demais indicadores em uma seção de **Resultado por competência**. Tornar explícitos os títulos **Receita por competência** e **Custos por competência**, mantendo margem, resultado e ponto de equilíbrio. Assim, valores previstos não parecem dinheiro já movimentado.
4. Substituir o quadro atual de “Caixa realizado” pelos novos destaques, evitando repetir a mesma informação. Identificar os subtotais do quadro de receita como recebida/a receber **da competência selecionada**.
5. Preservar os filtros existentes, o comparativo mensal, os indicadores de corretores/equipes e as seções recolhíveis de DRE e Qualidade financeira.

## Regras preservadas
- “Já entrou” usa receitas recebidas pela data efetiva de recebimento; “Já saiu” usa despesas pagas pela data efetiva de pagamento, dentro do período e dos filtros de unidade/setor selecionados.
- Receitas a receber, despesas a pagar e lançamentos cancelados não entram nesses destaques.
- Não alterar datas, categorias, lançamentos, cálculos financeiros ou dados históricos.
- O período continua sendo o selecionado no dashboard; não introduzir um novo corte de datas nem misturar competência com caixa.

## Detalhes técnicos
- O painel atual já disponibiliza entradas, saídas e resultado de caixa em `calcularPainel`, por meio de `calcularFluxoCaixa`.
- Reutilizar `p.geracaoCaixa.entradas`, `p.geracaoCaixa.saidas` e `p.geracaoCaixa.geracao` na apresentação de `PainelExecutivo`, sem mover cálculos para componentes.
- Usar as cores e a tipografia existentes no sistema.

## Validação
- Executar os testes existentes de painel e relatórios financeiros.
- Conferir na tela autenticada que os destaques correspondem aos totais de caixa do período e respondem aos filtros.
- Verificar a leitura em computador e celular, sem sobreposição e sem duplicidade do quadro de caixa.
