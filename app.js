// Dashboard de despesas da casa.
// Os dados vêm do _controle_comprovantes.json, gerado pela tarefa agendada
// "Comprovantes Despesas Casa" no iCloud Drive. O Mac publica uma cópia
// criptografada em data/despesas.enc; aqui ela é aberta com a senha da casa.
import { descriptografar } from "./cripto.js?v=19";
import { lerAjustes, salvarEdicao, aplicar, vazio, CAMPOS, valorDoCampo, CHAVE_TOKEN, CHAVE_PESSOA } from "./ajustes.js?v=19";

const ARQUIVO_DADOS = "data/despesas.enc";
const ARQUIVO_DATA = "data/atualizado.txt";
const ARQUIVO_EXEMPLO = "exemplo/controle_exemplo.json";
const CHAVE_SENHA = "despesas-dashboard-senha";
const CHAVE_VISAO = "despesas-visao-gastos";
const MOEDA_PRINCIPAL = "MXN";

const CATEGORIAS = [
  "Supermercado", "Restaurantes e Delivery", "Casa e Manutenção", "Eletrônicos e Tecnologia",
  "Transporte e Combustível", "Saúde e Farmácia", "Cuidados Pessoais e Beleza", "Vestuário",
  "Educação", "Lazer e Entretenimento", "Serviços e Assinaturas", "Pets", "Presentes",
];
// Lançamento que ainda espera a resposta à pergunta do bot (ou com uma categoria que não existe mais).
// Não é uma categoria: não dá para escolher ao editar.
const SEM_CATEGORIA = "Sem categoria";

// Cores dos cartões / formas de pagamento no fluxo (os conhecidos primeiro)
const CORES = ["var(--serie-1)", "var(--serie-2)", "var(--serie-3)", "var(--serie-4)", "var(--serie-5)", "var(--serie-6)"];
const ORDEM_CARTOES = ["BBVA", "Banamex", "Mercado Pago"];
// Cartões de crédito: dia do corte (fechamento da fatura). A data limite de pagamento
// é estimada em DIAS_PARA_PAGAR dias depois do corte; ajuste se o extrato disser outra.
const CARTOES_CREDITO = {
  "BBVA": { corte: 20, nomes: ["bbva", "bancomer"] },
  "Banamex": { corte: 3, nomes: ["banamex", "citibanamex"] },
  "Mercado Pago": { corte: 27, nomes: ["mercado pago", "mercadopago"] },
};
const DIAS_PARA_PAGAR = 20;
const FORMAS = { dinheiro: "Dinheiro", transferencia: "Transferência", debito: "Débito", credito: "Crédito (sem banco)", outro: "Outras formas" };

// Versão do código. Ao publicar uma mudança no dashboard, aumente aqui, em versao.txt
// e nos ?v= do index.html: os aparelhos com a versão antiga recarregam sozinhos.
const VERSAO = "19";

const $ = (id) => document.getElementById(id);
const fmt = {};
function moeda(v, cod = MOEDA_PRINCIPAL) {
  if (!fmt[cod]) {
    try {
      fmt[cod] = new Intl.NumberFormat("es-MX", { style: "currency", currency: cod });
    } catch (_) {  // código de moeda inválido no arquivo (ex. "PESOS"): mostra o número e o texto
      const n = new Intl.NumberFormat("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      fmt[cod] = { format: (x) => `${n.format(x)} ${cod}` };
    }
  }
  return fmt[cod].format(Number(v) || 0);
}

let despesas = [];          // lista normalizada (sem os ocultos)
let todas = [];             // inclusive os lançamentos ocultados
let brutos = [];            // comprovantes como vieram do arquivo
let estadoAjustes = { ajustes: vazio(), sha: null };
let ignorados = [];         // lançamentos que não puderam ser lidos
const MAX_PARCELAS = 600;   // 50 anos: acima disso é erro de digitação no arquivo
let mesSelecionado = chaveMes(new Date());
let visaoGastos = localStorage.getItem(CHAVE_VISAO) === "pagar" ? "pagar" : "comprado"; // "Por categoria" e "Por pessoa"
let origem = null;          // "nuvem" | "arquivo" | "exemplo"
let senhaAtual = null;
let ultimaCarga = 0;

// ---------- Datas ----------
function chaveMes(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function deslocarMes(chave, delta) {
  const [a, m] = chave.split("-").map(Number);
  return chaveMes(new Date(a, m - 1 + delta, 1));
}
function nomeMes(chave) {
  const [a, m] = chave.split("-").map(Number);
  const t = new Date(a, m - 1, 1).toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
  return t.charAt(0).toUpperCase() + t.slice(1);
}
function formatarData(iso) {
  if (typeof iso !== "string" || !iso.includes("-")) return "—";
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

// ---------- Normalização do arquivo de controle ----------
const idDe = (c, i) => c.guid_anexo || c.guid_mensagem || c.id_fatura || `item-${i}`;

function normalizar(c, i, edicao) {
  const dataMsg = String(c.data_mensagem || "").slice(0, 10);
  // Compra parcelada vista só na fatura (data da compra desconhecida): a parcela N está
  // na fatura com corte "fatura_corte"; a 1ª parcela ficou N-1 faturas antes.
  const pa = c.parcela_atual;
  const ancora = pa && /^\d{4}-\d{2}-\d{2}$/.test(pa.fatura_corte || "") && Number(pa.numero) >= 1
    ? { numero: Math.round(Number(pa.numero)), corte: pa.fatura_corte } : null;
  let data = /^\d{4}-\d{2}-\d{2}$/.test(c.data_compra || "") ? c.data_compra : dataMsg;
  if (!data && ancora) {
    const [a, m, dia] = ancora.corte.split("-").map(Number);
    const primeira = new Date(a, m - 1 - (ancora.numero - 1), dia);
    data = `${chaveMes(primeira)}-${String(dia).padStart(2, "0")}`;
  }
  // Contratos e financiamentos com dia fixo: a tarefa grava as datas e valores de cada parcela
  const cron = (Array.isArray(c.cronograma_parcelas) ? c.cronograma_parcelas : [])
    .filter((p) => p && /^\d{4}-\d{2}-\d{2}$/.test(p.data || "") && Number(p.parcela) >= 1 && Number(p.parcela) <= MAX_PARCELAS);
  const cronograma = cron.length ? Object.fromEntries(cron.map((p) =>
    [Math.round(Number(p.parcela)), { data: p.data, valor: Number(p.valor) > 0 ? Number(p.valor) : null }])) : null;
  const maiorCron = cron.length ? Math.max(...cron.map((p) => Math.round(Number(p.parcela)))) : 1;
  const parcelas = Math.min(MAX_PARCELAS, Math.max(Number(c.parcelas) > 1 ? Math.round(Number(c.parcelas)) : 1, maiorCron));
  // Valor exato da parcela cobrada pelo banco (ele arredonda e ajusta a última)
  const valorParcela = Number(c.valor_parcela) > 0 ? Number(c.valor_parcela) : null;
  let valor = typeof c.valor_total === "number" ? c.valor_total : parseFloat(c.valor_total);
  const valorEstimado = !Number.isFinite(valor) && valorParcela !== null;
  if (valorEstimado) valor = Math.round(valorParcela * parcelas * 100) / 100;
  const banco = c.cartao && c.cartao.banco_emissor;
  return {
    id: idDe(c, i),
    bruto: c,
    edicao: edicao || null,
    oculto: Boolean(edicao && edicao.oculto),
    data,
    dataEstimada: data !== c.data_compra,
    valorEstimado,
    valorParcela,
    dataMensagem: c.data_mensagem || "",
    local: c.local_compra || "Local não informado",
    descricao: c.descricao_compra || "",
    categoria: CATEGORIAS.includes(c.categoria) ? c.categoria : SEM_CATEGORIA,
    valor: Number.isFinite(valor) ? valor : null,
    moeda: (c.moeda || MOEDA_PRINCIPAL).toUpperCase(),
    parcelas,
    cartao: nomeBanco(banco) || FORMAS[c.forma_pagamento] || "Outras formas",
    cartaoDetalhe: c.cartao ? [c.cartao.bandeira, c.cartao.final && `final ${c.cartao.final}`].filter(Boolean).join(" ") : "",
    forma: c.forma_pagamento || "",
    pessoa: c.enviado_por || "—",
    texto: c.origem === "mensagem_texto",
    fatura: c.origem === "fatura_cartao",
    ancora,
    cronograma,
    arquivo: c.arquivo || "",
    observacoes: c.observacoes || "",
  };
}

// "BBVA BANCOMER" → "BBVA", "Citibanamex" → "Banamex"; outros nomes ficam como vieram
function nomeBanco(banco) {
  if (!banco) return "";
  const b = String(banco).toLowerCase();
  const achado = Object.entries(CARTOES_CREDITO).find(([, c]) => c.nomes.some((n) => b.includes(n)));
  return achado ? achado[0] : String(banco);
}

// Um gasto lançado a partir da fatura do cartão e também enviado como comprovante no grupo
// aparece duas vezes: fica o comprovante (mesmo cartão, valor até $1 e data até 5 dias).
// Se a fatura diz que a compra foi parcelada e o comprovante não, valem as parcelas da fatura.
function semRepetidos(lista) {
  const dias = (a, b) => Math.abs(new Date(a) - new Date(b)) / 864e5;
  const outros = lista.filter((d) => !d.fatura);
  return lista.filter((f) => {
    if (!f.fatura || f.ancora) return true;
    const d = outros.find((o) => o.cartao === f.cartao && o.valor !== null && f.valor !== null &&
      Math.abs(o.valor - f.valor) <= 1 && dias(o.data, f.data) <= 5);
    if (!d) return true;
    if (f.parcelas > 1 && d.parcelas === 1 && !d.cronograma) {
      d.parcelas = f.parcelas;
      d.valorParcela = f.valorParcela;
      d.parcelasDaFatura = true;
    }
    return false;
  });
}

function carregarDados(json) {
  const lista = Array.isArray(json) ? json : json && json.comprovantes;
  if (!Array.isArray(lista)) throw new Error("o arquivo não tem a lista \"comprovantes\"");
  brutos = lista;
  montar();
  // Abre no mês atual; se ele estiver vazio, no mês mais recente com dados
  const atual = chaveMes(new Date());
  if (!despesas.some((d) => d.data.startsWith(atual)) && despesas.length) {
    mesSelecionado = despesas.map((d) => d.data.slice(0, 7)).sort().pop();
  } else {
    mesSelecionado = atual;
  }
  preencherFiltros();
  mostrarPainel();
  render();
}

// Aplica as edições feitas no dashboard por cima dos dados originais
function montar() {
  const edicoes = podeEditar() ? estadoAjustes.ajustes.edicoes || {} : {};
  ignorados = [];
  todas = semRepetidos(brutos.map((c, i) => {
    try {
      if (!c || typeof c !== "object") return null;
      const e = edicoes[idDe(c, i)];
      return normalizar(aplicar(c, e), i, e);
    } catch (err) {  // um lançamento com dado estranho não derruba o painel
      ignorados.push(`${(c && c.local_compra) || `item ${i + 1}`} (${err.message})`);
      return null;
    }
  }).filter((d) => d && d.data));
  const visiveis = todas.filter((d) => !d.oculto);
  try {
    calcularPagamentos(visiveis);
  } catch (err) {
    mostrarErro("Pago / não pago: " + err.message, err);
  }
  // Comprovantes que pagaram uma parcela ou uma fatura já estão contados nela
  despesas = visiveis.filter((d) => !d.pagaParcela && !d.pagaFatura);
}

// ---------- Cálculos ----------
const principal = (d) => d.valor !== null && d.moeda === MOEDA_PRINCIPAL;
const doMes = (mes) => despesas.filter((d) => d.data.startsWith(mes));
const soma = (lista) => lista.reduce((s, d) => s + d.valor, 0);

// Gastos do mês, em MXN, para o total, as categorias e as pessoas: [{ categoria, pessoa, valor, parcela }].
// Contratos pagos à mão em parcelas (aluguel, financiamento...) contam a parcela que vence em
// cada mês, e não o valor total no mês em que começaram. As demais compras (inclusive as
// parceladas no cartão) contam inteiras no mês da compra.
const ehContrato = (d) => Boolean(d.aMao) && d.parcelas > 1;
function gastosDoMes(mes) {
  const gasto = (d, valor, parcela) => ({ categoria: d.categoria, pessoa: d.pessoa, valor, parcela });
  return despesas.filter(principal).flatMap((d) => ehContrato(d)
    ? parcelasDe(d).filter((x) => x.mes === mes).map((x) => gasto(d, x.valor, true))
    : d.data.startsWith(mes) ? [gasto(d, d.valor, false)] : []);
}

// O que se paga no mês: as mesmas compras e parcelas do fluxo de pagamento, para que as
// categorias e as pessoas somem o mesmo que "A pagar neste mês".
const aPagarNoMes = (fluxoMes) => Object.values(fluxoMes || {}).flatMap((f) => f.itens)
  .map(({ d, valor }) => ({ categoria: d.categoria, pessoa: d.pessoa, valor }));

// Em que mês cada compra (e cada parcela) é paga.
// Cartão de crédito com corte conhecido: a compra até o dia do corte entra na fatura
// daquele mês; depois do corte, na do mês seguinte. A parcela N entra N-1 faturas depois.
// O mês de pagamento é o da data limite (corte + DIAS_PARA_PAGAR).
// Débito, dinheiro, transferência e cartões sem corte cadastrado: mês da compra.
const iso = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
const hoje = () => iso(new Date());
// Compra no cartão de crédito: entra na fatura. Débito, dinheiro e transferência, não, mesmo
// que o banco tenha cartão. Com cronograma de dia fixo, só se a forma for "credito".
const ehCartao = (d) => Boolean(CARTOES_CREDITO[d.cartao]) && !["debito", "dinheiro", "transferencia"].includes(d.forma) &&
  (d.forma === "credito" || !d.cronograma);
// Pagamentos que vocês fazem à mão (dinheiro, transferência...): só esses têm controle de pago.
// Cartão de crédito e débito já são pagos na compra.
const pagaAMao = (d) => !ehCartao(d) && d.forma !== "debito" && d.forma !== "credito";

// Avança (passo 1) ou recua (passo -1) até um dia de semana
function diaUtil(dt, passo) {
  while (dt.getDay() === 0 || dt.getDay() === 6) dt.setDate(dt.getDate() + passo);
  return dt;
}

// dataPag = dia em que a parcela é paga (data limite da fatura, ou a data da parcela)
function datasDaParcela(d, p) {
  const r = datasBase(d, p);
  r.dataPag = iso(r.vence || r.quando);
  return r;
}
// Pago fora do cartão a um banco que também tem cartão (ex. financiamento BBVA por
// transferência): fica separado da fatura do cartão no fluxo
const chaveSemCartao = (d) => d.forma === "debito" ? "Débito"
  : CARTOES_CREDITO[d.cartao] ? `${d.cartao} · ${(FORMAS[d.forma] || "outra forma").replace(/ \(.*\)$/, "")}` : d.cartao;

function datasBase(d, p) {
  const credito = ehCartao(d) && CARTOES_CREDITO[d.cartao];
  const cron = !credito && d.cronograma && d.cronograma[p + 1];
  if (cron) {
    const [a, m, dia] = cron.data.split("-").map(Number);
    return { chave: chaveSemCartao(d), mes: cron.data.slice(0, 7), corte: null, vence: null, quando: new Date(a, m - 1, dia) };
  }
  if (credito && d.ancora) {
    const [a, m, dia] = d.ancora.corte.split("-").map(Number);
    const corte = new Date(a, m - 1 + p - (d.ancora.numero - 1), dia);
    const vence = new Date(corte.getFullYear(), corte.getMonth(), corte.getDate() + DIAS_PARA_PAGAR);
    return { chave: d.cartao, mes: chaveMes(vence), corte, vence };
  }
  const [a, m, dia] = d.data.split("-").map(Number);
  if (!credito) {
    const ultimo = new Date(a, m + p, 0).getDate();
    const quando = new Date(a, m - 1 + p, Math.min(dia, ultimo));
    return { chave: chaveSemCartao(d), mes: chaveMes(quando), corte: null, vence: null, quando };
  }
  // A compra é lançada pelo banco no dia útil seguinte, e o extrato só leva o que foi lançado
  // até o dia do corte (se o corte cai no fim de semana, até a sexta antes). Ex.: corte de
  // domingo 20/12: compras até quinta 17 entram; de sexta 18 em diante, na fatura seguinte.
  // (Conferido com os extratos BBVA de nov e dez e Banamex de dez. Feriados não são considerados.)
  const lancada = diaUtil(new Date(a, m - 1, dia + 1), 1);
  let k = 0;
  while (lancada > diaUtil(new Date(a, m - 1 + k, credito.corte), -1)) k++;
  const corte = new Date(a, m - 1 + k + p, credito.corte);
  const vence = new Date(corte.getFullYear(), corte.getMonth(), corte.getDate() + DIAS_PARA_PAGAR);
  return { chave: d.cartao, mes: chaveMes(vence), corte, vence };
}

// Parcela p (0 = primeira). Com o valor exato do banco, a última leva a diferença.
function valorDaParcela(d, p) {
  const cron = d.cronograma && d.cronograma[p + 1];
  if (cron && cron.valor) return cron.valor;
  if (!d.valorParcela) return d.valor / d.parcelas;
  if (p < d.parcelas - 1 || d.valorEstimado) return d.valorParcela;
  const ultima = d.valor - d.valorParcela * (d.parcelas - 1);
  return ultima > 0 ? Math.round(ultima * 100) / 100 : d.valorParcela;
}

// Parcelas de um lançamento: [{ n, valor, chave, mes, corte, vence, dataPag, pago, via }]
function parcelasDe(d) {
  return (d._parcelas ||= Array.from({ length: d.parcelas }, (_, p) =>
    ({ n: p + 1, valor: valorDaParcela(d, p), ...datasDaParcela(d, p), pago: false, via: null, origemPago: "" })));
}

// { "2027-01": { "BBVA": { total, corte, vence, itens: [{ d, n, valor, x }] } } }
function fluxoDe(lista) {
  const meses = {};
  lista.filter(principal).forEach((d) => {
    parcelasDe(d).forEach((x) => {
      const f = ((meses[x.mes] ||= {})[x.chave] ||= { total: 0, corte: x.corte, vence: x.vence, itens: [] });
      f.total += x.valor;
      f.itens.push({ d, n: x.n, valor: x.valor, x });
    });
  });
  return meses;
}
const fluxoPorMes = () => fluxoDe(despesas);

// ---------- Pago / não pago ----------
// Cada parcela (ou pagamento à vista) já vencida conta como paga; as futuras, como não pagas.
// Um comprovante enviado ao grupo com o valor de uma parcela de contrato/financiamento (até
// 20 dias antes ou 10 depois da data) marca essa parcela como paga; um comprovante com o valor
// total da fatura de um cartão marca a fatura inteira. Esse comprovante não conta de novo nos
// totais (é o pagamento de algo que já está lá). Marcar à mão, na edição, prevalece sobre tudo.
function calcularPagamentos(lista) {
  const dia = hoje();
  const manual = (d, n) => d.edicao && d.edicao.pagas ? d.edicao.pagas[n] : undefined;
  lista.forEach((d) => { delete d._parcelas; delete d._palavras; delete d.pagaParcela; delete d.pagaFatura; });
  const ehRecibo = (d) => !d.fatura && d.parcelas === 1 && !d.cronograma && !ehCartao(d) && principal(d) && d.valor > 0;
  const recibos = lista.filter(ehRecibo).sort((a, b) => a.data.localeCompare(b.data));
  const diasEntre = (a, b) => (new Date(a) - new Date(b)) / 864e5;

  // 1. Parcelas de contratos, financiamentos, aluguel... (fora do cartão)
  const alvos = [];
  lista.filter((d) => d.parcelas > 1 && pagaAMao(d) && principal(d)).forEach((d) =>
    parcelasDe(d).forEach((x) => { if (manual(d, x.n) !== false) alvos.push({ d, x }); }));
  // Valor exato da parcela (do banco ou do cronograma): aceita até 0,3% de diferença.
  // Valor estimado (total ÷ parcelas): até 1%, mas só se o comprovante citar o contrato
  // (ex. "BYD", "BBVA"), para um gasto qualquer de valor parecido não virar pagamento.
  const semAcento = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const GENERICAS = new Set(["financiamento", "parcela", "parcelas", "pagamento", "credito", "contrato",
    "mensalidade", "para", "com", "dos", "das", "pago", "conta", "banco", "transferencia"]);
  const palavrasDe = (d) => (d._palavras ||= [...new Set(semAcento(`${d.local} ${d.descricao}`)
    .split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !GENERICAS.has(w)))]);
  const citaContrato = (r, d) => {
    const texto = ` ${semAcento(`${r.local} ${r.descricao} ${r.observacoes}`).replace(/[^a-z0-9]+/g, " ")} `;
    return palavrasDe(d).some((w) => texto.includes(` ${w} `));
  };
  const valorExato = (a) => Boolean((a.d.cronograma && a.d.cronograma[a.x.n] && a.d.cronograma[a.x.n].valor) ||
    (a.d.valorParcela && !a.d.valorEstimado));
  const casa = (r, a) => {
    const dif = Math.abs(r.valor - a.x.valor);
    return valorExato(a) ? dif <= Math.max(1, a.x.valor * 0.003)
      : dif <= Math.max(1, a.x.valor * 0.01) && citaContrato(r, a.d);
  };
  recibos.forEach((r) => {
    let melhor = null, menor = Infinity;
    alvos.forEach((a) => {
      if (a.x.via || a.d === r || !casa(r, a)) return;
      const dias = diasEntre(r.data, a.x.dataPag);
      if (dias < -20 || dias > 10 || Math.abs(dias) >= menor) return;
      melhor = a;
      menor = Math.abs(dias);
    });
    if (melhor) {
      melhor.x.via = r;
      r.pagaParcela = { d: melhor.d, n: melhor.x.n };
    }
  });

  // 2. Fatura inteira de um cartão
  const fluxo = fluxoDe(lista.filter((d) => !d.pagaParcela));
  recibos.filter((r) => !r.pagaParcela).forEach((r) => {
    for (const [mes, cartoes] of Object.entries(fluxo)) {
      for (const [cartao, f] of Object.entries(cartoes)) {
        if (!f.corte || r.pagaFatura || f.pagaPor || Math.abs(r.valor - f.total) > 1) continue;
        const dias = diasEntre(r.data, iso(f.vence));
        if (r.data < iso(f.corte) || dias > 10) continue;
        f.pagaPor = r;
        r.pagaFatura = { cartao, mes };
        f.itens.forEach(({ d, x }) => { if (manual(d, x.n) !== false) x.via ||= r; });
      }
    }
  });

  // 3. Situação final de cada parcela
  lista.forEach((d) => {
    const ps = parcelasDe(d);
    const aMao = pagaAMao(d);
    d.aMao = aMao;
    ps.forEach((x) => {
      if (!aMao) {
        x.auto = x.pago = true;
        x.origemPago = ehCartao(d) || d.forma === "credito" ? "no cartão de crédito" : "no débito";
        return;
      }
      const m = manual(d, x.n);
      x.auto = Boolean(x.via) || x.dataPag <= dia;
      x.pago = m === undefined ? x.auto : Boolean(m);
      x.origemPago = m !== undefined ? "marcado à mão" : x.via ? "pelo comprovante" : x.pago ? "data já passou" : "";
    });
    d.nPagas = ps.filter((x) => x.pago).length;
    d.pago = d.nPagas === ps.length;
  });
}

const totalDoMes = (fluxoMes) => Object.values(fluxoMes || {}).reduce((s, f) => s + f.total, 0);
const diaMes = (dt) => `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}`;

function coresCartoes() {
  const nomes = [...new Set(despesas.map((d) => d.cartao))];
  nomes.sort((a, b) => {
    const ia = ORDEM_CARTOES.indexOf(a), ib = ORDEM_CARTOES.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    if (a === "Outras formas") return 1;
    if (b === "Outras formas") return -1;
    return a.localeCompare(b);
  });
  return Object.fromEntries(nomes.map((n, i) => [n, CORES[Math.min(i, CORES.length - 1)]]));
}

// ---------- Renderização ----------
function render() {
  $("mesAtual").textContent = nomeMes(mesSelecionado);
  const lista = doMes(mesSelecionado);
  const gastos = gastosDoMes(mesSelecionado);
  const total = soma(gastos);
  const nParcelas = gastos.filter((g) => g.parcela).length;
  const nCompras = lista.filter((d) => !(ehContrato(d) && principal(d))).length;

  $("totalMes").textContent = moeda(total);
  $("totalCompras").textContent = `${nCompras} compra(s)` + (nParcelas ? ` + ${nParcelas} parcela(s) de contrato` : "");

  const fluxo = fluxoPorMes();
  $("totalFluxoMes").textContent = moeda(totalDoMes(fluxo[mesSelecionado]));

  // Falta pagar: parcelas e compras que vencem neste mês e ainda não foram pagas
  const abertas = Object.values(fluxo[mesSelecionado] || {}).flatMap((f) => f.itens).filter((i) => !i.x.pago);
  $("totalPendente").textContent = moeda(abertas.reduce((t, i) => t + i.valor, 0));
  $("valorPendente").textContent = abertas.length ? `${abertas.length} pagamento(s) em aberto` : "tudo pago";

  // Total a pagar (faturas com parcelas + à vista) comparado ao do mês anterior
  const mesAnt = deslocarMes(mesSelecionado, -1);
  const aPagar = totalDoMes(fluxo[mesSelecionado]);
  const anterior = totalDoMes(fluxo[mesAnt]);
  const curto = (k) => nomeMes(k).replace(/ de \d{4}$/, "");
  // O valor do mês selecionado já está no card "A pagar neste mês"
  $("totalAnterior").textContent = `${curto(mesAnt)}: ${moeda(anterior)}`;
  const comp = $("comparacao");
  const dif = $("diferenca");
  const delta = Math.round((aPagar - anterior) * 100) / 100;
  const classe = delta > 0 ? "erro" : delta < 0 ? "ok" : "";
  dif.className = "diferenca " + classe;
  comp.className = classe;
  if (anterior > 0) {
    const pct = (delta / anterior) * 100;
    comp.textContent = delta === 0 ? "= 0%" : `${delta > 0 ? "▲" : "▼"} ${Math.abs(pct).toFixed(0)}%`;
  } else {
    comp.textContent = "—";
  }
  dif.textContent = delta === 0 ? "sem variação"
    : `${delta > 0 ? "+" : "−"}${moeda(Math.abs(delta))}`;

  // Outras moedas e valores ausentes não entram nas somas
  const outras = {};
  lista.filter((d) => d.valor !== null && d.moeda !== MOEDA_PRINCIPAL)
    .forEach((d) => (outras[d.moeda] = (outras[d.moeda] || 0) + d.valor));
  const semValor = lista.filter((d) => d.valor === null).length;
  const avisos = Object.entries(outras).map(([m, v]) => moeda(v, m));
  if (semValor) avisos.push(`${semValor} compra(s) sem valor`);
  if (ignorados.length) avisos.push(`${ignorados.length} lançamento(s) com dados que não deu para ler: ${ignorados.join("; ")}`);
  $("avisoMoedas").hidden = !avisos.length;
  $("avisoMoedas").textContent = avisos.length ? `Fora dos totais: ${avisos.join(" · ")}.` : "";

  // Cada parte é desenhada à parte: um erro numa não deixa o painel em branco
  const parte = (nome, fn) => {
    try { fn(); } catch (err) { mostrarErro(`${nome}: ${err.message}`, err); }
  };
  const pagar = visaoGastos === "pagar";
  const itens = pagar ? aPagarNoMes(fluxo[mesSelecionado]) : gastos;
  const totalVisao = soma(itens);
  document.querySelectorAll("#visaoGastos button").forEach((b) =>
    b.setAttribute("aria-pressed", String(b.dataset.visao === visaoGastos)));
  $("visaoTotal").textContent = `Total ${moeda(totalVisao)}`;
  $("visaoExplica").textContent = pagar
    ? "O que vence no mês: faturas dos cartões (com as parcelas) e pagamentos à vista. Fecha com o fluxo de pagamento."
    : "O que foi comprado no mês, mesmo que o cartão só cobre depois, mais as parcelas de contratos.";
  parte("Por categoria", () => renderBarras($("categorias"), agrupar(itens, "categoria"), totalVisao));
  parte("Por pessoa", () => renderBarras($("pessoas"), agrupar(itens, "pessoa"), totalVisao));
  parte("Lançamentos", () => renderLista(lista));
  parte("Fluxo", () => renderFluxo(fluxo));
}

function mostrarErro(texto, err) {
  console.error(err || texto);
  if (window.__mostrarErro) window.__mostrarErro(texto + (err && err.stack ? "\n" + String(err.stack).split("\n").slice(0, 3).join("\n") : ""));
}

function agrupar(lista, campo) {
  const s = {};
  lista.forEach((d) => (s[d[campo]] = (s[d[campo]] || 0) + d.valor));
  return Object.entries(s).sort((a, b) => b[1] - a[1]);
}

function renderBarras(el, ordem, total) {
  el.innerHTML = "";
  if (!ordem.length) {
    el.innerHTML = '<p class="vazio">Sem dados.</p>';
    return;
  }
  ordem.forEach(([nome, v]) => {
    const pct = total ? (v / total) * 100 : 0;
    const linha = document.createElement("div");
    linha.className = "cat-linha";
    linha.innerHTML = `<span></span><div class="barra"><div style="width:${pct.toFixed(1)}%"></div></div><span class="v"></span>`;
    linha.children[0].textContent = nome;
    linha.children[2].textContent = moeda(v);
    linha.title = `${pct.toFixed(1)}% do total`;
    el.appendChild(linha);
  });
}

function renderFluxo(meses) {
  const el = $("fluxo");
  const leg = $("fluxoLegenda");
  const desde = $("fluxoAnteriores").checked ? "" : chaveMes(new Date());
  const chaves = Object.keys(meses).filter((k) => k >= desde).sort();
  leg.innerHTML = "";
  el.innerHTML = "";
  if (!chaves.length) {
    el.innerHTML = '<p class="vazio">Nada a pagar daqui para frente.</p>';
    return;
  }
  const cores = coresCartoes();
  cores["Débito"] ||= "var(--serie-6)";
  // Pagamentos fora do cartão a bancos (ex. "BBVA · Transferência") usam a cor do banco
  Object.values(meses).forEach((m) => Object.keys(m).forEach((c) => {
    cores[c] ||= cores[c.split(" · ")[0]] || "var(--serie-6)";
  }));
  const totais = chaves.map((k) => totalDoMes(meses[k]));
  const maior = Math.max(...totais);
  const presentes = Object.keys(cores).filter((c) => chaves.some((k) => meses[k][c]));

  presentes.forEach((c) => {
    const s = chaves.reduce((t, k) => t + (meses[k][c]?.total || 0), 0);
    const item = document.createElement("span");
    item.className = "leg";
    item.innerHTML = `<i style="background:${cores[c]}"></i><span></span>`;
    const corte = CARTOES_CREDITO[c] ? ` (corte dia ${CARTOES_CREDITO[c].corte})` : "";
    item.lastChild.textContent = `${c}${corte} ${moeda(s)}`;
    leg.appendChild(item);
  });
  const geral = document.createElement("span");
  geral.className = "leg total";
  geral.textContent = `Total ${moeda(totais.reduce((s, v) => s + v, 0))}`;
  leg.appendChild(geral);

  chaves.forEach((k, i) => {
    const bloco = document.createElement("details");
    bloco.className = "fluxo-mes" + (k === mesSelecionado ? " atual" : "");
    bloco.innerHTML = `<summary><span class="m"></span><strong class="t"></strong>
      <span class="barra-fluxo" style="width:${((totais[i] / maior) * 100).toFixed(2)}%"></span>
      <small class="det"></small></summary><div class="faturas"></div>`;
    bloco.querySelector(".m").textContent = nomeMes(k);
    bloco.querySelector(".t").textContent = moeda(totais[i]);
    const barra = bloco.querySelector(".barra-fluxo");
    const faturas = bloco.querySelector(".faturas");
    const partes = [];
    presentes.forEach((c) => {
      const f = meses[k][c];
      if (!f) return;
      const seg = document.createElement("span");
      seg.style.flexGrow = f.total;
      seg.style.background = cores[c];
      seg.title = `${c}: ${moeda(f.total)}`;
      barra.appendChild(seg);
      partes.push(`${c} ${moeda(f.total)}`);

      // Detalhe: a fatura de cada cartão, com as compras e parcelas que a compõem
      const fat = document.createElement("div");
      fat.className = "fatura";
      fat.innerHTML = `<div class="fatura-topo"><i></i><strong class="c"></strong><span class="quando"></span><strong class="v"></strong></div><ul></ul>`;
      fat.querySelector("i").style.background = cores[c];
      fat.querySelector(".c").textContent = c;
      fat.querySelector(".quando").textContent = f.corte
        ? `corte ${diaMes(f.corte)} · pagar até ~${diaMes(f.vence)}`
        : "pago no dia de cada compra ou parcela";
      fat.querySelector(".v").textContent = moeda(f.total);
      const aMao = f.itens.filter((i) => i.d.aMao);
      if (aMao.length) {
        const aberto = aMao.filter((i) => !i.x.pago).reduce((t, i) => t + i.valor, 0);
        const totalAMao = aMao.reduce((t, i) => t + i.valor, 0);
        fat.querySelector(".quando").textContent += aberto < 0.005 ? " · ✓ pago" : aberto < totalAMao - 0.005 ? ` · falta ${moeda(aberto)}` : " · não pago";
      }
      const ul = fat.querySelector("ul");
      f.itens.sort((a, b) => a.d.data.localeCompare(b.d.data)).forEach(({ d, n, valor, x }) => {
        const li = document.createElement("li");
        if (d.aMao) {
          li.className = x.pago ? "paga" : "nao-paga";
          li.title = x.pago ? `Pago (${x.origemPago})` : "Não pago";
        }
        li.innerHTML = "<span></span><span></span><span></span>";
        const semData = d.ancora && d.dataEstimada;
        li.children[0].textContent = semData ? "MSI" : formatarData(x.corte ? d.data : x.dataPag).slice(0, 5);
        li.children[0].title = semData ? "Meses sem juros (data da compra não informada)" : "";
        const nome = d.fatura && d.descricao && d.descricao !== d.local ? `${d.local} — ${d.descricao}` : d.local;
        li.children[1].textContent = `${nome}${d.parcelas > 1 ? ` · parcela ${n}/${d.parcelas}` : ""}`;
        // Na conferência com o extrato: o que veio do grupo (e não da fatura do banco)
        if (f.corte && !d.fatura) li.children[1].insertAdjacentHTML("beforeend", ' <span class="tag">comprovante</span>');
        li.children[2].textContent = `${d.aMao && x.pago ? "✓ " : ""}${moeda(valor)}`;
        ul.appendChild(li);
      });
      faturas.appendChild(fat);
    });
    bloco.querySelector(".det").textContent = partes.join(" · ");
    el.appendChild(bloco);
  });
}

function renderLista(lista) {
  if ($("filtroStatus").value === "oculto") lista = todas.filter((d) => d.oculto && d.data.startsWith(mesSelecionado));
  const busca = $("busca").value.trim().toLowerCase();
  const cat = $("filtroCategoria").value;
  const pessoa = $("filtroPessoa").value;
  const status = $("filtroStatus").value;

  // Além das compras do mês, as parcelas a pagar à mão (aluguel, financiamento...) que vencem nele
  const linhas = lista.map((d) => ({ d, x: null, data: d.data }));
  if (status !== "oculto") {
    despesas.filter((d) => d.aMao && d.parcelas > 1 && !lista.includes(d)).forEach((d) =>
      (d._parcelas || []).filter((x) => x.mes === mesSelecionado).forEach((x) => linhas.push({ d, x, data: x.dataPag })));
  }
  const pagoDe = (l) => (l.x ? l.x.pago : l.d.pago);
  const itens = linhas
    .filter(({ d }) => !busca || `${d.local} ${d.descricao} ${d.cartao} ${d.observacoes}`.toLowerCase().includes(busca))
    .filter(({ d }) => !cat || d.categoria === cat)
    .filter(({ d }) => !pessoa || d.pessoa === pessoa)
    .filter((l) => !status || status === "oculto" || (status === "pago" ? pagoDe(l) : !pagoDe(l)))
    .sort((a, b) => b.data.localeCompare(a.data) || b.d.dataMensagem.localeCompare(a.d.dataMensagem));

  const ul = $("lista");
  ul.innerHTML = "";
  itens.forEach(({ d, x }) => {
    if (x) return ul.appendChild(linhaParcela(d, x));
    const li = document.createElement("li");
    li.className = "item" + (d.pago ? " pago" : "") + (d.oculto ? " oculto" : "");
    li.innerHTML = `
      <details>
        <summary>
          <span class="status" aria-hidden="true"></span>
          <span class="desc"><span class="t"></span><small></small></span>
          <span class="valor"></span>
        </summary>
        <dl class="detalhes"></dl>
      </details>`;
    li.querySelector(".status").textContent = d.pago ? "✓" : "•";
    li.querySelector(".status").title = d.pago ? "Pago" : "Não pago";
    li.querySelector(".t").textContent = d.descricao && d.descricao !== d.local ? `${d.local} — ${d.descricao}` : d.local;

    const small = li.querySelector("small");
    small.textContent = `${formatarData(d.data)} · ${d.categoria} · ${d.cartao} · ${d.pessoa}`;
    const tag = (texto, extra = "") => small.insertAdjacentHTML("beforeend", `<span class="tag ${extra}">${texto}</span>`);
    if (d.parcelas > 1) tag(`${d.parcelas}x`);
    if (d.texto) tag("por mensagem");
    if (d.fatura) tag("da fatura");
    if (d.ancora && d.dataEstimada) tag("data estimada", "aviso-tag");
    else if (d.dataEstimada) tag("data da mensagem", "aviso-tag");
    if (d.valorEstimado) tag("valor estimado", "aviso-tag");
    if (d.valor !== null && d.valor < 0) tag("devolução");
    if (d.aMao && d.parcelas > 1 && d.nPagas !== undefined) tag(`${d.nPagas}/${d.parcelas} pagas`, d.pago ? "" : "pendente");
    else if (!d.pago && !d.oculto) tag("não pago", "pendente");
    if (d.oculto) tag("oculto", "aviso-tag");
    else if (d.edicao) tag("editado", "editado");

    li.querySelector(".valor").textContent = d.valor === null ? "—" : moeda(d.valor, d.moeda);

    const dl = li.querySelector(".detalhes");
    const linha = (rotulo, valor) => {
      if (!valor) return;
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = rotulo;
      dd.textContent = valor;
      dl.append(dt, dd);
    };
    if (d.parcelas > 1 && d.valor !== null) linha("Parcelas", `${d.parcelas} × ${moeda(d.valorParcela || d.valor / d.parcelas, d.moeda)}`);
    if (d.valorEstimado) linha("Valor", "estimado: a fatura mostra só a parcela, não o valor original da compra");
    linha("Pagamento", [d.cartao, d.cartaoDetalhe, d.forma && `(${d.forma})`].filter(Boolean).join(" "));
    linha("Enviado em", d.dataMensagem);
    if (d.ancora) linha("Na fatura", `parcela ${d.ancora.numero}/${d.parcelas} no corte de ${formatarData(d.ancora.corte)}` +
      (d.dataEstimada ? " (data da compra não informada; mês estimado pela 1ª parcela)" : ""));
    linha("Comprovante", d.arquivo || (d.texto ? "informado por mensagem de texto" : d.fatura ? "lançado a partir da fatura do cartão" : ""));
    linha("Observações", d.observacoes);
    const ps = d._parcelas || [];
    const recibos = ps.filter((x) => x.via).map((x) => `${d.parcelas > 1 ? `parcela ${x.n}: ` : ""}${x.via.arquivo || x.via.local} (${formatarData(x.via.data)})`);
    if (recibos.length) linha("Pago com", [...new Set(recibos)].join(" · "));
    const proxima = d.aMao && ps.find((x) => !x.pago);
    if (proxima) linha("Próximo pagamento", `${d.parcelas > 1 ? `parcela ${proxima.n} · ` : ""}${formatarData(proxima.dataPag)} · ${moeda(proxima.valor, d.moeda)}`);
    if (d.edicao) linha("Editado", [d.edicao.por, d.edicao.em && new Date(d.edicao.em).toLocaleString("pt-BR",
      { dateStyle: "short", timeStyle: "short" })].filter(Boolean).join(" em "));
    if (podeEditar()) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "secundario btn-editar";
      b.textContent = "Editar";
      b.addEventListener("click", () => abrirEdicao(d));
      li.querySelector("details").appendChild(b);
    }
    ul.appendChild(li);
  });
  $("vazio").hidden = itens.length > 0;
  $("vazio").textContent = linhas.length ? "Nenhuma despesa encontrada com esses filtros." : "Nenhuma despesa neste mês.";
}

// Parcela de um pagamento à mão que vence no mês (a compra/contrato é de outro mês)
function linhaParcela(d, x) {
  const li = document.createElement("li");
  li.className = "item parcela-prevista" + (x.pago ? " pago" : "");
  li.innerHTML = `
    <details>
      <summary>
        <span class="status" aria-hidden="true"></span>
        <span class="desc"><span class="t"></span><small></small></span>
        <span class="valor"></span>
      </summary>
      <dl class="detalhes"></dl>
    </details>`;
  li.querySelector(".status").textContent = x.pago ? "✓" : "•";
  li.querySelector(".status").title = x.pago ? "Pago" : "Não pago";
  const nome = d.descricao && d.descricao !== d.local ? `${d.local} — ${d.descricao}` : d.local;
  li.querySelector(".t").textContent = `${nome} · parcela ${x.n}/${d.parcelas}`;
  const small = li.querySelector("small");
  small.textContent = `vence ${formatarData(x.dataPag)} · ${d.categoria} · ${d.cartao} · ${d.pessoa}`;
  const tag = (texto, extra = "") => small.insertAdjacentHTML("beforeend", `<span class="tag ${extra}">${texto}</span>`);
  tag(x.pago ? "pago" : "não pago", x.pago ? "" : "pendente");
  if (x.origemPago === "pelo comprovante" || x.origemPago === "marcado à mão") tag(x.origemPago);
  li.querySelector(".valor").textContent = moeda(x.valor, d.moeda);

  const dl = li.querySelector(".detalhes");
  const linha = (rotulo, valor) => {
    if (!valor) return;
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = rotulo;
    dd.textContent = valor;
    dl.append(dt, dd);
  };
  linha("Contrato", `${d.parcelas} parcelas · total ${d.valor === null ? "—" : moeda(d.valor, d.moeda)} · ${d.nPagas}/${d.parcelas} pagas`);
  linha("1ª parcela", formatarData(d.data));
  if (x.via) linha("Pago com", `${x.via.arquivo || x.via.local} (${formatarData(x.via.data)})`);
  linha("Observações", d.observacoes);
  if (podeEditar()) {
    const marcar = document.createElement("button");
    marcar.type = "button";
    marcar.className = "btn-editar";
    marcar.textContent = x.pago ? "Marcar como não pago" : "Marcar como pago";
    marcar.addEventListener("click", () => marcarParcela(d, x, !x.pago, marcar));
    const editar = document.createElement("button");
    editar.type = "button";
    editar.className = "secundario btn-editar";
    editar.textContent = "Editar";
    editar.addEventListener("click", () => abrirEdicao(d));
    li.querySelector("details").append(marcar, editar);
  }
  return li;
}

function preencherFiltros() {
  const cat = $("filtroCategoria");
  const pes = $("filtroPessoa");
  cat.length = 1;
  pes.length = 1;
  CATEGORIAS.forEach((c) => cat.add(new Option(c, c)));
  if (despesas.some((d) => d.categoria === SEM_CATEGORIA)) cat.add(new Option(SEM_CATEGORIA, SEM_CATEGORIA));
  [...new Set(despesas.map((d) => d.pessoa))].sort().forEach((p) => pes.add(new Option(p, p)));
}

// ---------- Telas ----------
function mostrarPainel() {
  $("telaSenha").hidden = true;
  $("painel").hidden = false;
  $("navMes").hidden = false;
  $("conta").hidden = false;
  $("btnAtualizar").hidden = origem === "arquivo";
}

function mostrarSenha(erro) {
  $("telaSenha").hidden = false;
  $("painel").hidden = true;
  $("navMes").hidden = true;
  $("conta").hidden = true;
  $("erroSenha").hidden = !erro;
  $("erroSenha").textContent = erro || "";
  if (!erro) $("senha").value = "";
}

// ---------- Carregar os dados ----------
async function abrirDaNuvem(senha) {
  const resp = await fetch(`${ARQUIVO_DADOS}?t=${Date.now()}`, { cache: "no-store" });
  if (resp.status === 404) throw new Error("ainda não há dados publicados pelo Mac. Use \"Abrir arquivo do iCloud\".");
  if (!resp.ok) throw new Error(`não foi possível baixar os dados (${resp.status})`);
  const json = await descriptografar(new Uint8Array(await resp.arrayBuffer()), senha);
  senhaAtual = senha;
  origem = "nuvem";
  avisoAjustes = "";
  try {
    estadoAjustes = await lerAjustes(senha, localStorage.getItem(CHAVE_TOKEN));
  } catch (err) {
    // Chave do GitHub com problema: mostra as edições publicadas no site, sem poder salvar
    avisoAjustes = ` · Edições: ${err.message}`;
    try { estadoAjustes = await lerAjustes(senha, null); } catch (_) { estadoAjustes = { ajustes: vazio(), sha: null }; }
  }
  ultimaCarga = Date.now();
  carregarDados(json);

  let quando = "";
  try {
    const r = await fetch(`${ARQUIVO_DATA}?t=${Date.now()}`, { cache: "no-store" });
    if (r.ok) quando = (await r.text()).trim();
  } catch (_) { /* sem data: tudo bem */ }
  $("origem").textContent = (quando ? `Atualizado pelo Mac em ${quando}` : "Dados publicados pelo Mac") + avisoAjustes;
}

async function abrirArquivo(e) {
  const arquivos = [...(e.target.files || [])];
  e.target.value = "";
  if (!arquivos.length) return;
  try {
    const comprovantes = [];
    for (const arquivo of arquivos) {
      const json = JSON.parse((await arquivo.text()).replace(/^\uFEFF/, ""));
      const lista = Array.isArray(json) ? json : json && json.comprovantes;
      if (!Array.isArray(lista)) throw new Error(`${arquivo.name} não tem a lista "comprovantes"`);
      comprovantes.push(...lista);
    }
    origem = "arquivo";
    carregarDados({ comprovantes });
    $("origem").textContent = `Arquivo(s) aberto(s) do aparelho: ${arquivos.map((a) => a.name).join(", ")}`;
  } catch (err) {
    alert("Não foi possível abrir o arquivo: " + err.message);
  }
}

$("formSenha").addEventListener("submit", async (e) => {
  e.preventDefault();
  const senha = $("senha").value;
  const botao = e.submitter || $("formSenha").querySelector("button[type=submit]");
  botao.disabled = true;
  botao.textContent = "Abrindo...";
  try {
    await abrirDaNuvem(senha);
    if ($("lembrar").checked) localStorage.setItem(CHAVE_SENHA, senha);
  } catch (err) {
    mostrarSenha("Não foi possível abrir: " + err.message);
  } finally {
    botao.disabled = false;
    botao.textContent = "Abrir";
  }
});

$("arquivoLocal").addEventListener("change", abrirArquivo);
$("arquivoLocal2").addEventListener("change", abrirArquivo);

$("btnSair").addEventListener("click", () => {
  localStorage.removeItem(CHAVE_SENHA);
  senhaAtual = null;
  despesas = [];
  todas = [];
  brutos = [];
  estadoAjustes = { ajustes: vazio(), sha: null };
  origem = null;
  mostrarSenha();
});

async function atualizar() {
  if (origem !== "nuvem" || !senhaAtual) return;
  const mes = mesSelecionado;
  try {
    await abrirDaNuvem(senhaAtual);
    mesSelecionado = mes;
    render();
  } catch (err) {
    $("origem").textContent = "Não foi possível atualizar: " + err.message;
  }
}
$("btnAtualizar").addEventListener("click", atualizar);
// Ao voltar para o app (iPhone/iPad), busca a versão mais nova se passou 5 min
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - ultimaCarga > 5 * 60 * 1000) atualizar();
});

// ---------- Edição de lançamentos ----------
// As edições ficam em data/ajustes.enc (criptografado). Para gravar, cada aparelho precisa,
// uma vez, de uma chave do GitHub com permissão de escrita só no repositório Despesas.
let avisoAjustes = "";
let emEdicao = null;
let valoresIniciais = {};
const podeEditar = () => origem === "nuvem" && Boolean(senhaAtual);

function abrirEdicao(d) {
  emEdicao = d;
  const f = $("formEditar");
  const original = d.bruto;
  const atual = aplicar(original, d.edicao);
  $("edCategoria").length = 0;
  if (!CATEGORIAS.includes(valorDoCampo(atual, "categoria"))) $("edCategoria").add(new Option("Escolha a categoria", ""));
  CATEGORIAS.forEach((c) => $("edCategoria").add(new Option(c, c)));
  CAMPOS.forEach((campo) => {
    const el = f.elements[campo];
    const v = valorDoCampo(atual, campo);
    if (el.type === "checkbox") el.checked = Boolean(v);
    else if (campo === "categoria") el.value = CATEGORIAS.includes(v) ? v : "";
    else if (campo === "valor_total") el.value = v === null || v === "" ? (d.valor ?? "") : v;
    else if (campo === "parcelas") el.value = Number(v) > 1 ? Math.round(Number(v)) : 1;
    else if (campo === "banco_emissor") el.value = v ? nomeBanco(v) : "";
    else if (campo === "moeda") el.value = (v || MOEDA_PRINCIPAL).toUpperCase();
    else el.value = v ?? "";
  });
  valoresIniciais = Object.fromEntries(CAMPOS.map((c) => [c, lerCampo(c)]));
  // Pago / não pago de cada parcela
  const box = $("edPagas");
  box.innerHTML = "";
  if (d.aMao === false) box.innerHTML = '<p class="sub">Pago no cartão (crédito ou débito): não precisa controlar. ' +
    'Para controlar, troque a forma de pagamento para dinheiro ou transferência.</p>';
  else (d._parcelas || []).forEach((x) => {
    const l = document.createElement("label");
    l.className = "check";
    l.innerHTML = '<input type="checkbox" /><span></span>';
    l.firstChild.checked = x.pago;
    l.firstChild.dataset.n = x.n;
    l.firstChild.dataset.auto = x.auto ? "1" : "";
    const quando = x.corte ? `fatura ${d.cartao}, vence ${formatarData(x.dataPag)}` : formatarData(x.dataPag);
    l.lastChild.textContent = `${d.parcelas > 1 ? `Parcela ${x.n} · ` : "Pago · "}${quando} · ${moeda(x.valor, d.moeda)}` +
      (x.origemPago && x.origemPago !== "data já passou" ? ` (${x.origemPago})` : "");
    box.appendChild(l);
  });
  $("edPagasTodas").hidden = d.aMao === false || (d._parcelas || []).length < 3;
  requestAnimationFrame(() => {   // mostra a partir da primeira parcela em aberto
    const aberta = box.querySelector("input:not(:checked)");
    if (aberta) box.scrollTop = aberta.parentElement.offsetTop - box.offsetTop - 30;
  });
  $("edTitulo").textContent = d.local;
  $("edOcultar").textContent = d.oculto ? "Mostrar de novo" : "Ocultar lançamento";
  $("edDesfazer").hidden = !d.edicao;
  $("edErro").hidden = true;
  const token = localStorage.getItem(CHAVE_TOKEN);
  $("edToken").value = "";
  $("edToken").placeholder = token ? "chave salva neste aparelho (deixe em branco)" : "github_pat_...";
  $("edPessoa").value = localStorage.getItem(CHAVE_PESSOA) || "";
  $("edConfig").open = !token || !localStorage.getItem(CHAVE_PESSOA);
  $("dlgEditar").showModal();
  document.activeElement?.blur(); // no iPhone, não abre o teclado sozinho
}

function lerCampo(campo) {
  const el = $("formEditar").elements[campo];
  if (el.type === "checkbox") return el.checked;
  if (campo === "valor_total") return el.value === "" ? null : Math.round(parseFloat(el.value) * 100) / 100;
  if (campo === "parcelas") return Math.max(1, Math.round(Number(el.value) || 1));
  if (campo === "moeda") return el.value.trim().toUpperCase() || MOEDA_PRINCIPAL;
  return el.value.trim() || null;
}

// Guarda as edições anteriores mais os campos mexidos agora; o que voltou a ficar
// igual ao arquivo original deixa de ser edição
function camposAlterados() {
  const original = emEdicao.bruto;
  const campos = { ...(emEdicao.edicao?.campos || {}) };
  CAMPOS.forEach((campo) => {
    const v = lerCampo(campo);
    if (v !== valoresIniciais[campo]) campos[campo] = v;
  });
  const mesmo = {
    parcelas: (a) => (Number(a) > 1 ? Math.round(Number(a)) : 1),
    categoria: (a) => (CATEGORIAS.includes(a) ? a : null),
    moeda: (a) => (a || MOEDA_PRINCIPAL).toUpperCase(),
    banco_emissor: (a) => (a ? nomeBanco(a) : null),
    valor_total: (a) => (a === null || a === undefined || a === "" ? null : Number(a)),
  };
  CAMPOS.forEach((campo) => {
    if (!(campo in campos)) return;
    const norm = mesmo[campo] || ((a) => a ?? null);
    if (norm(valorDoCampo(original, campo)) === norm(campos[campo])) delete campos[campo];
  });
  // Mudou valor ou nº de parcelas: a parcela exata da fatura deixa de valer
  delete campos.valor_parcela;
  if (("valor_total" in campos || "parcelas" in campos) && original.valor_parcela) campos.valor_parcela = null;
  return campos;
}

async function gravarEdicao(edicao) {
  const erro = $("edErro");
  erro.hidden = true;
  const novoToken = $("edToken").value.trim();
  if (novoToken) localStorage.setItem(CHAVE_TOKEN, novoToken);
  if ($("edPessoa").value) localStorage.setItem(CHAVE_PESSOA, $("edPessoa").value);
  const token = localStorage.getItem(CHAVE_TOKEN);
  if (!token) {
    $("edConfig").open = true;
    erro.textContent = "Para salvar, informe a chave do GitHub deste aparelho (só na primeira vez).";
    erro.hidden = false;
    return;
  }
  if (edicao) edicao = { ...edicao, em: new Date().toISOString(), por: localStorage.getItem(CHAVE_PESSOA) || "" };
  const botoes = $("dlgEditar").querySelectorAll("button");
  botoes.forEach((b) => (b.disabled = true));
  try {
    // Com chave nova (ou depois de erro), relê para ter a versão atual do arquivo
    if (novoToken || !estadoAjustes.sha) {
      const lido = await lerAjustes(senhaAtual, token);
      estadoAjustes = lido;
    }
    estadoAjustes = await salvarEdicao(emEdicao.id, edicao, senhaAtual, token, estadoAjustes);
    avisoAjustes = "";
    const mes = mesSelecionado;
    montar();
    mesSelecionado = mes;
    preencherFiltros();
    render();
    $("dlgEditar").close();
  } catch (err) {
    erro.textContent = "Não foi possível salvar: " + err.message;
    erro.hidden = false;
  } finally {
    botoes.forEach((b) => (b.disabled = false));
  }
}

// Botão "Marcar como pago" da lista: grava só a situação dessa parcela
async function marcarParcela(d, x, pago, botao) {
  if (!localStorage.getItem(CHAVE_TOKEN)) return abrirEdicao(d);  // pede a chave no diálogo
  const pagas = { ...(d.edicao?.pagas || {}) };
  if (pago === x.auto) delete pagas[x.n]; else pagas[x.n] = pago;
  const base = d.edicao ? { ...d.edicao } : { campos: {} };
  delete base.em; delete base.por;
  if (Object.keys(pagas).length) base.pagas = pagas; else delete base.pagas;
  const vazia = !Object.keys(base.campos || {}).length && !base.pagas && !base.oculto;
  const edicao = vazia ? null : { ...base, em: new Date().toISOString(), por: localStorage.getItem(CHAVE_PESSOA) || "" };
  botao.disabled = true;
  botao.textContent = "Salvando...";
  try {
    const token = localStorage.getItem(CHAVE_TOKEN);
    if (!estadoAjustes.sha) estadoAjustes = await lerAjustes(senhaAtual, token);
    estadoAjustes = await salvarEdicao(d.id, edicao, senhaAtual, token, estadoAjustes);
    const mes = mesSelecionado;
    montar();
    mesSelecionado = mes;
    render();
  } catch (err) {
    alert("Não foi possível salvar: " + err.message);
    botao.disabled = false;
    botao.textContent = pago ? "Marcar como pago" : "Marcar como não pago";
  }
}

// Só fica guardado o que foi marcado diferente do automático (data / comprovante)
function pagasMarcadas() {
  const pagas = {};
  $("edPagas").querySelectorAll("input").forEach((el) => {
    if (el.checked !== Boolean(el.dataset.auto)) pagas[el.dataset.n] = el.checked;
  });
  return pagas;
}
function montarEdicao(oculto) {
  const campos = camposAlterados();
  const pagas = pagasMarcadas();
  const tem = Object.keys(campos).length || Object.keys(pagas).length || oculto;
  return tem ? { campos, ...(Object.keys(pagas).length ? { pagas } : {}), ...(oculto ? { oculto } : {}) } : null;
}
$("formEditar").addEventListener("submit", (e) => {
  e.preventDefault();
  gravarEdicao(montarEdicao(Boolean(emEdicao.edicao && emEdicao.edicao.oculto)));
});
$("edOcultar").addEventListener("click", () => {
  const oculto = !emEdicao.oculto;
  if (oculto && !confirm("Ocultar este lançamento? Ele sai dos totais, mas pode ser mostrado de novo em \"Ocultos\".")) return;
  gravarEdicao(montarEdicao(oculto));
});
$("edPagasTodas").addEventListener("click", () => {
  const caixas = [...$("edPagas").querySelectorAll("input")];
  const marcar = caixas.some((c) => !c.checked);
  caixas.forEach((c) => (c.checked = marcar));
});
$("edDesfazer").addEventListener("click", () => {
  if (confirm("Desfazer todas as edições deste lançamento e voltar aos dados originais?")) gravarEdicao(null);
});
$("edCancelar").addEventListener("click", () => $("dlgEditar").close());
$("edEsquecer").addEventListener("click", () => {
  localStorage.removeItem(CHAVE_TOKEN);
  $("edToken").placeholder = "github_pat_...";
  alert("Chave do GitHub removida deste aparelho.");
});

// ---------- Navegação e filtros ----------
$("mesAnterior").addEventListener("click", () => { mesSelecionado = deslocarMes(mesSelecionado, -1); render(); });
$("mesProximo").addEventListener("click", () => { mesSelecionado = deslocarMes(mesSelecionado, 1); render(); });
["busca", "filtroCategoria", "filtroPessoa", "filtroStatus", "fluxoAnteriores"].forEach((id) => $(id).addEventListener("input", render));

$("visaoGastos").addEventListener("click", (e) => {
  const botao = e.target.closest("button[data-visao]");
  if (!botao) return;
  visaoGastos = botao.dataset.visao;
  localStorage.setItem(CHAVE_VISAO, visaoGastos);
  render();
});

// ---------- Exportar ----------
$("btnExportar").addEventListener("click", () => {
  const esc = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const linhas = [["Data", "Local", "Descrição", "Categoria", "Valor", "Moeda", "Parcelas", "Cartão", "Pessoa", "Pago"].join(";")];
  doMes(mesSelecionado)
    .sort((a, b) => a.data.localeCompare(b.data))
    .forEach((d) => linhas.push([
      formatarData(d.data), esc(d.local), esc(d.descricao), esc(d.categoria),
      d.valor === null ? "" : d.valor.toFixed(2).replace(".", ","), d.moeda, d.parcelas,
      esc(d.cartao), esc(d.pessoa), d.pago ? "Sim" : d.parcelas > 1 ? `${d.nPagas}/${d.parcelas}` : "Não",
    ].join(";")));
  const url = URL.createObjectURL(new Blob(["﻿" + linhas.join("\n")], { type: "text/csv;charset=utf-8" }));
  Object.assign(document.createElement("a"), { href: url, download: `despesas-${mesSelecionado}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

// ---------- Atualização do código ----------
// O Safari (e o app da Tela de Início) guarda a página por um tempo. Se o servidor tiver
// uma versão mais nova, recarrega num endereço novo (?v=...), que não vem do cache.
async function verificarVersao() {
  try {
    const r = await fetch(`versao.txt?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return;
    const nova = (await r.text()).trim();
    if (!nova || nova === VERSAO || sessionStorage.getItem("despesas-recarregou") === nova) return;
    sessionStorage.setItem("despesas-recarregou", nova);
    const url = new URL(location.href);
    url.searchParams.set("v", nova);
    location.replace(url.toString());
  } catch (_) { /* sem internet: segue com o que tem */ }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") verificarVersao();
});

// ---------- Inicialização ----------
window.__despesasCarregou = true;
verificarVersao();
(async function iniciar() {
  if (new URLSearchParams(location.search).has("exemplo")) {
    const json = await (await fetch(ARQUIVO_EXEMPLO)).json();
    origem = "exemplo";
    carregarDados(json);
    $("origem").textContent = "Dados de exemplo (fictícios)";
    $("btnAtualizar").hidden = true;
    return;
  }
  const salva = localStorage.getItem(CHAVE_SENHA);
  if (!salva) return mostrarSenha();
  try {
    await abrirDaNuvem(salva);
  } catch (err) {
    if (err.message === "senha incorreta") localStorage.removeItem(CHAVE_SENHA);
    mostrarSenha("Não foi possível abrir: " + err.message);
  }
})();
