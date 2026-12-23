# Despesas de Casa — dashboard

Dashboard para acompanhar as despesas da casa no iPhone, iPad e Mac. Ele é só de leitura e
segue o mesmo conceito do app `despesas-casa` do repositório HelloWorld: navegação por mês,
cards de resumo, fluxo de pagamento por cartão, gastos por categoria e lista com filtros.

## De onde vêm os dados

```
iMessage "Despesas Casa"
      │  tarefa agendada "Comprovantes Despesas Casa" (de hora em hora)
      ▼
iCloud Drive/Gestão de Despesas/Comprovantes/_controle_comprovantes.json
      │  Mac: launchd percebe a mudança → sync/sincronizar.sh
      │       criptografa (AES-256 + senha) → git push
      ▼
GitHub Pages: data/despesas.enc  →  iPhone / iPad / Mac abrem o link e digitam a senha
```

- O JSON **nunca é publicado aberto**: só a cópia criptografada (`data/despesas.enc`). A senha
  fica nas Chaves do Mac e nos aparelhos de vocês (opção "Lembrar neste aparelho").
- **Plano B:** o botão **Abrir arquivo do iCloud** lê o `_controle_comprovantes.json` direto do
  app Arquivos. Funciona mesmo com o Mac desligado, e nada sai do aparelho.
- Para ver o dashboard com dados fictícios, abra o link com `?exemplo` no final.

## O que o dashboard mostra

| Seção | Conteúdo |
|---|---|
| Gastos neste mês | Compras do mês, em MXN (pela `data_compra`) + parcelas de contratos pagos à mão (aluguel, financiamento...) que vencem no mês |
| A pagar neste mês | Faturas dos cartões que vencem no mês (com as parcelas) + compras à vista em dinheiro, débito ou transferência |
| Falta pagar neste mês | Parcelas e compras que vencem no mês e ainda não foram pagas |
| A pagar vs. mês anterior | Variação do "a pagar" em relação ao mês anterior (% e valor) |
| Fluxo de pagamento | Quanto vocês pagam em cada mês, por cartão. Tocando no mês aparece cada fatura, com o corte, a data limite e as compras e parcelas que a compõem |
| Por categoria / Por pessoa | Distribuição dos gastos do mês (`categoria`, `enviado_por`). Um contrato conta a parcela do mês, não o valor total no mês em que começou. O botão **Comprado no mês / A pagar no mês** troca a soma: em "A pagar" entram as faturas e parcelas que vencem no mês, e o total é igual ao do fluxo de pagamento. Cada aparelho lembra a escolha |
| Lançamentos | Lista com busca e filtros. Toque num item para ver as parcelas, o cartão, o comprovante e as observações |

### Pago / não pago
O controle é para os pagamentos feitos à mão (dinheiro, transferência, outros). O que foi pago
no **cartão de crédito ou débito** já conta como **pago** (a fatura do cartão segue no fluxo).

- Já venceu (data da compra ou da parcela até hoje): **pago**. Futuro: **não pago**.
- **Comprovante enviado ao grupo** com o valor de uma parcela de contrato/financiamento/aluguel
  (diferença até 1%, entre 20 dias antes e 10 dias depois da data da parcela) marca essa parcela
  como paga. Com o valor total da fatura de um cartão (diferença até $1, entre o corte e 10 dias
  depois do vencimento), marca a fatura inteira. Esse comprovante não soma de novo nos totais: aparece
  no detalhe do lançamento, em "Pago com".
- Na lista de cada mês aparecem também as **parcelas que vencem nele** (aluguel, financiamento...),
  com o botão **Marcar como pago** / **Marcar como não pago**.
- **À mão**: Editar → Pagamento → marque/desmarque cada parcela. Prevalece sobre o automático;
  desmarcar uma parcela paga por comprovante desfaz a ligação (o comprovante volta a contar como gasto).

Contratos com dia fixo (`cronograma_parcelas`, gravado pela tarefa quando a mensagem diz "parcela X
de Y" e "todo dia N") usam as datas e valores de cada parcela. O campo `lancado` não é mais usado.

### Lançamentos a partir das faturas dos cartões
Gastos que aparecem na fatura do cartão (e não chegaram como comprovante no grupo) ficam em
`iCloud Drive/Gestão de Despesas/Comprovantes/_faturas_cartoes.json`, no mesmo formato do arquivo
de controle, com `"origem": "fatura_cartao"`. O Mac junta os dois arquivos antes de criptografar.
O arquivo da tarefa agendada não é alterado.

- **Compras parceladas sem juros (MSI)** cuja data não aparece na fatura levam
  `"parcela_atual": {"numero": 11, "fatura_corte": "2026-12-03"}`. A partir disso o dashboard
  calcula as parcelas seguintes; a lista mostra a compra no mês estimado da 1ª parcela.
- **Valor exato da parcela:** o banco arredonda a parcela e ajusta a última. Com `"valor_parcela"`
  o dashboard usa o valor cobrado e deixa a diferença para a última parcela.
- **Última parcela de compra antiga** (ex.: "03 DE 03 PANDORA"), quando a fatura não mostra o valor
  original: `"valor_total": null` com `"valor_parcela"`; o valor da compra aparece como estimado.
- **Devoluções** entram com valor negativo.
- **Sem repetição:** se o mesmo gasto também foi enviado como comprovante (mesmo cartão, valor até
  $1 e data até 5 dias de diferença), fica só o comprovante.
- **Plano B:** no botão "Abrir arquivo do iCloud", dá para escolher os dois arquivos juntos.

### Cortes dos cartões
Ficam em `CARTOES_CREDITO`, no começo do `app.js`: BBVA dia 20, Banamex dia 3, Mercado Pago dia 27.
- Uma compra feita **até o dia do corte** entra na fatura daquele mês; depois do corte, na fatura do mês seguinte.
- Numa compra parcelada, a 1ª parcela entra nessa fatura e cada parcela seguinte na fatura do mês seguinte.
- O mês de pagamento é o da data limite, estimada em `DIAS_PARA_PAGAR` (20) dias depois do corte. Exemplo: BBVA com corte em 20/12 vence por volta de 09/01, então conta em janeiro.
- Compras no débito, em dinheiro ou por transferência contam no mês da compra.

### Categorias
A lista fica em `CATEGORIAS`, no começo do `app.js`, e precisa ser igual à do bot. Não existe "Outros":
quando o bot não consegue definir a categoria, ele pergunta no grupo com a lista numerada. Até a resposta
chegar, o lançamento aparece como **Sem categoria** (conta nos totais e pode ser filtrado); também dá para
escolher a categoria em Editar.

Valores em outras moedas e compras sem valor aparecem na lista, mas ficam fora dos totais (há um
aviso). Quando falta a `data_compra`, usa-se a data da mensagem, com a etiqueta "data da mensagem".

## Instalação

### 1. GitHub Pages
No plano gratuito, o GitHub Pages só publica a partir de repositório **público**. Como os dados vão
criptografados, dá para deixar este repositório público (Settings → General → Change visibility).
Outra opção é o plano GitHub Pro, que permite Pages com repositório privado. Mesmo assim o site
fica aberto para quem tiver o link, então a criptografia continua necessária.

Depois: Settings → Pages → Source: *Deploy from a branch* → `main` / `/ (root)`.

### 2. No Mac (uma vez)
```bash
git clone https://github.com/gubernard/Despesas.git ~/Despesas
cd ~/Despesas
bash sync/instalar.sh
```
O instalador pede a senha (mínimo de 10 caracteres), guarda nas Chaves, cria o agente do
launchd e já faz a primeira publicação.

O `git push` precisa de uma credencial do GitHub no Mac (o GitHub não aceita a senha da conta).
Faça uma vez, **antes** do instalador (funciona em Mac Intel, sem Homebrew):

1. Crie um token em github.com/settings/personal-access-tokens/new: *Only select repositories*
   › **Despesas**; *Repository permissions › Contents*: **Read and write**.
2. No Terminal:
   ```bash
   git config --global credential.helper osxkeychain
   cd ~/Despesas && bash sync/sincronizar.sh --forcar
   ```
   Em *Username* digite `gubernard` e em *Password* cole o token. O macOS guarda nas Chaves.

Quando o token expirar, o log mostra "git push falhou": gere outro token, apague o antigo em
Acesso às Chaves (busque "github.com") e repita o passo 2.

- Log: `~/Library/Logs/despesas-sync.log`
- Forçar uma publicação: `bash sync/sincronizar.sh --forcar`
- Trocar a senha: rode `bash sync/instalar.sh` de novo
- Remover: `bash sync/instalar.sh --remover`

#### Permissões
Se o log mostrar `Operation not permitted` ao ler a pasta do iCloud: Ajustes do Sistema →
Privacidade e Segurança → Acesso Total ao Disco → **+** → adicione `/bin/bash`
(Cmd+Shift+G para digitar o caminho).

### 3. No iPhone / iPad
Abra o link do GitHub Pages no Safari → Compartilhar → **Adicionar à Tela de Início**. O
dashboard abre como um app. Ele busca os dados novos ao ser aberto e quando você volta a ele
(depois de 5 minutos).

### 4. Editar lançamentos (opcional, uma vez por aparelho)
Na lista de lançamentos, abra um item e toque em **Editar**: dá para corrigir data, local,
descrição, categoria, valor, moeda, parcelas, forma de pagamento, banco do cartão, pessoa,
"já lançado" e observações, ou **ocultar** o lançamento (sai dos totais; aparece no filtro
"Ocultos" para mostrar de novo). **Desfazer edições** volta aos dados originais.

As edições não mexem nos arquivos do iCloud (a tarefa agendada continua dona deles): ficam em
`data/ajustes.enc`, criptografado com a mesma senha da casa, e são aplicadas por cima dos dados.
Para gravar, cada aparelho precisa de uma chave do GitHub, digitada só no próprio aparelho:

1. github.com → Settings → Developer settings → Personal access tokens → **Fine-grained tokens**
   → Generate new token.
2. Repository access: **Only select repositories** → `Despesas`.
3. Permissions → Repository permissions → **Contents: Read and write** (nada mais).
4. No dashboard: Editar → **Configuração deste aparelho** → cole a chave e escolha quem está
   editando (Gustavo/Gabriela). Fica guardada só naquele aparelho; "Esquecer chave" remove.

Sem a chave, o aparelho vê as edições já feitas, mas não salva novas.

## Arquivos

```
index.html, app.js, style.css   dashboard (HTML/JS puro, sem build)
cripto.js                       abre o data/despesas.enc com a senha (WebCrypto)
ajustes.js                      edições feitas no dashboard (data/ajustes.enc, via API do GitHub)
manifest.webmanifest, icone.png "Adicionar à Tela de Início"
data/despesas.enc               dados criptografados (gerado pelo Mac, não editar)
data/atualizado.txt             hora da última publicação
data/ajustes.enc                edições feitas no dashboard (criptografado)
exemplo/controle_exemplo.json   dados fictícios (?exemplo)
sync/sincronizar.sh             valida → criptografa → confere → commit/push
sync/instalar.sh                senha nas Chaves + agente do launchd
```

A criptografia é `openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256`. Se mudar as
iterações, mude também em `cripto.js`.

## Publicar mudanças no dashboard
Ao alterar `app.js`, `style.css` ou `index.html`, aumente o número da versão em três lugares:
`VERSAO` no `app.js`, o arquivo `versao.txt` e os `?v=` do `index.html` e dos `import` (app.js e ajustes.js). Os aparelhos com a
versão antiga percebem a diferença ao abrir o dashboard e recarregam sozinhos.
