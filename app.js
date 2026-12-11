// Dashboard de despesas da casa (somente leitura).
// Os dados vêm do _controle_comprovantes.json, gerado pela tarefa agendada
// "Comprovantes Despesas Casa" no iCloud Drive. O Mac publica uma cópia
// criptografada em data/despesas.enc; aqui ela é aberta com a senha da casa.
import { descriptografar } from "./cripto.js";

const ARQUIVO_DADOS = "data/despesas.enc";
const ARQUIVO_DATA = "data/atualizado.txt";
const ARQUIVO_EXEMPLO = "exemplo/controle_exemplo.json";
const CHAVE_SENHA = "despesas-dashboard-senha";
const MOEDA_PRINCIPAL = "MXN";

const CATEGORIAS = [
  "Supermercado", "Restaurantes e Delivery", "Casa e Manutenção", "Eletrônicos e Tecnologia",
  "Transporte e Combustível", "Saúde e Farmácia", "Cuidados Pessoais e Beleza", "Vestuário",
  "Educação", "Lazer e Entretenimento", "Serviços e Assinaturas", "Pets", "Outros",
];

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
const VERSAO = "5";

const $ = (id) => document.getElementById(id);
const fmt = {};
function moeda(v, cod = MOEDA_PRINCIPAL) {
  fmt[cod] ||= new Intl.NumberFormat("es-MX", { style: "currency", currency: cod });
  return fmt[cod].format(v);
}

let despesas = [];          // lista normalizada
let mesSelecionado = chaveMes(new Date());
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
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
}

// ---------- Normalização do arquivo de controle ----------
function normalizar(c, i) {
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
  const parcelas = Number(c.parcelas) > 1 ? Math.round(Number(c.parcelas)) : 1;
  // Valor exato da parcela cobrada pelo banco (ele arredonda e ajusta a última)
  const valorParcela = Number(c.valor_parcela) > 0 ? Number(c.valor_parcela) : null;
  let valor = typeof c.valor_total === "number" ? c.valor_total : parseFloat(c.valor_total);
  const valorEstimado = !Number.isFinite(valor) && valorParcela !== null;
  if (valorEstimado) valor = Math.round(valorParcela * parcelas * 100) / 100;
  const banco = c.cartao && c.cartao.banco_emissor;
  return {
    id: c.guid_anexo || c.guid_mensagem || c.id_fatura || `item-${i}`,
    data,
    dataEstimada: data !== c.data_compra,
    valorEstimado,
    valorParcela,
    dataMensagem: c.data_mensagem || "",
    local: c.local_compra || "Local não informado",
    descricao: c.descricao_compra || "",
    categoria: CATEGORIAS.includes(c.categoria) ? c.categoria : "Outros",
    valor: Number.isFinite(valor) ? valor : null,
    moeda: (c.moeda || MOEDA_PRINCIPAL).toUpperCase(),
    parcelas,
    cartao: nomeBanco(banco) || FORMAS[c.forma_pagamento] || "Outras formas",
    cartaoDetalhe: c.cartao ? [c.cartao.bandeira, c.cartao.final && `final ${c.cartao.final}`].filter(Boolean).join(" ") : "",
    forma: c.forma_pagamento || "",
    pessoa: c.enviado_por || "—",
    lancado: Boolean(c.lancado),
    texto: c.origem === "mensagem_texto",
    fatura: c.origem === "fatura_cartao",
    ancora,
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
function semRepetidos(lista) {
  const dias = (a, b) => Math.abs(new Date(a) - new Date(b)) / 864e5;
  const outros = lista.filter((d) => !d.fatura);
  return lista.filter((f) => !f.fatura || f.ancora || !outros.some((d) =>
    d.cartao === f.cartao && d.valor !== null && f.valor !== null &&
    Math.abs(d.valor - f.valor) <= 1 && dias(d.data, f.data) <= 5));
}

function carregarDados(json) {
  const lista = Array.isArray(json) ? json : json && json.comprovantes;
  if (!Array.isArray(lista)) throw new Error("o arquivo não tem a lista \"comprovantes\"");
  despesas = semRepetidos(lista.map(normalizar).filter((d) => d.data));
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

// ---------- Cálculos ----------
const principal = (d) => d.valor !== null && d.moeda === MOEDA_PRINCIPAL;
const doMes = (mes) => despesas.filter((d) => d.data.startsWith(mes));
const soma = (lista) => lista.reduce((s, d) => s + d.valor, 0);

// Em que mês cada compra (e cada parcela) é paga.
// Cartão de crédito com corte conhecido: a compra até o dia do corte entra na fatura
// daquele mês; depois do corte, na do mês seguinte. A parcela N entra N-1 faturas depois.
// O mês de pagamento é o da data limite (corte + DIAS_PARA_PAGAR).
// Débito, dinheiro, transferência e cartões sem corte cadastrado: mês da compra.
function datasDaParcela(d, p) {
  const credito = d.forma !== "debito" && CARTOES_CREDITO[d.cartao];
  if (credito && d.ancora) {
    const [a, m, dia] = d.ancora.corte.split("-").map(Number);
    const corte = new Date(a, m - 1 + p - (d.ancora.numero - 1), dia);
    const vence = new Date(corte.getFullYear(), corte.getMonth(), corte.getDate() + DIAS_PARA_PAGAR);
    return { chave: d.cartao, mes: chaveMes(vence), corte, vence };
  }
  const [a, m, dia] = d.data.split("-").map(Number);
  if (!credito) {
    const quando = new Date(a, m - 1 + p, Math.min(dia, 28));
    return { chave: d.forma === "debito" ? "Débito" : d.cartao, mes: chaveMes(quando), corte: null, vence: null };
  }
  const corte = new Date(a, m - 1 + (dia > credito.corte ? 1 : 0) + p, credito.corte);
  const vence = new Date(corte.getFullYear(), corte.getMonth(), corte.getDate() + DIAS_PARA_PAGAR);
  return { chave: d.cartao, mes: chaveMes(vence), corte, vence };
}

// Parcela p (0 = primeira). Com o valor exato do banco, a última leva a diferença.
function valorDaParcela(d, p) {
  if (!d.valorParcela) return d.valor / d.parcelas;
  if (p < d.parcelas - 1 || d.valorEstimado) return d.valorParcela;
  const ultima = d.valor - d.valorParcela * (d.parcelas - 1);
  return ultima > 0 ? Math.round(ultima * 100) / 100 : d.valorParcela;
}

// { "2027-01": { "BBVA": { total, corte, vence, itens: [{ d, n, valor }] } } }
function fluxoPorMes() {
  const meses = {};
  despesas.filter(principal).forEach((d) => {
    for (let p = 0; p < d.parcelas; p++) {
      const parcela = valorDaParcela(d, p);
      const { chave, mes, corte, vence } = datasDaParcela(d, p);
      const f = ((meses[mes] ||= {})[chave] ||= { total: 0, corte, vence, itens: [] });
      f.total += parcela;
      f.itens.push({ d, n: p + 1, valor: parcela });
    }
  });
  return meses;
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
  const emMxn = lista.filter(principal);
  const total = soma(emMxn);

  $("totalMes").textContent = moeda(total);
  $("totalCompras").textContent = `${lista.length} compra(s)`;

  const fluxo = fluxoPorMes();
  $("totalFluxoMes").textContent = moeda(totalDoMes(fluxo[mesSelecionado]));

  const pendentes = lista.filter((d) => !d.lancado);
  $("totalPendente").textContent = String(pendentes.length);
  $("valorPendente").textContent = pendentes.length ? moeda(soma(pendentes.filter(principal))) : "tudo lançado";

  // Comparação com o mês anterior: variação em % e em dinheiro
  const mesAnt = deslocarMes(mesSelecionado, -1);
  const anterior = soma(doMes(mesAnt).filter(principal));
  const curto = (k) => nomeMes(k).replace(/ de \d{4}$/, "");
  const emAndamento = mesSelecionado === chaveMes(new Date()) ? " (até hoje)" : "";
  $("totalAnterior").textContent =
    `${curto(mesAnt)}: ${moeda(anterior)} · ${curto(mesSelecionado)}${emAndamento}: ${moeda(total)}`;
  const comp = $("comparacao");
  const dif = $("diferenca");
  const delta = Math.round((total - anterior) * 100) / 100;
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
  $("avisoMoedas").hidden = !avisos.length;
  $("avisoMoedas").textContent = avisos.length ? `Fora dos totais: ${avisos.join(" · ")}.` : "";

  renderBarras($("categorias"), agrupar(emMxn, "categoria"), total);
  renderBarras($("pessoas"), agrupar(emMxn, "pessoa"), total);
  renderLista(lista);
  renderFluxo(fluxo);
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
        : "pago na data da compra";
      fat.querySelector(".v").textContent = moeda(f.total);
      const ul = fat.querySelector("ul");
      f.itens.sort((a, b) => a.d.data.localeCompare(b.d.data)).forEach(({ d, n, valor }) => {
        const li = document.createElement("li");
        li.innerHTML = "<span></span><span></span><span></span>";
        const semData = d.ancora && d.dataEstimada;
        li.children[0].textContent = semData ? "MSI" : formatarData(d.data).slice(0, 5);
        li.children[0].title = semData ? "Meses sem juros (data da compra não informada)" : "";
        const nome = d.fatura && d.descricao && d.descricao !== d.local ? `${d.local} — ${d.descricao}` : d.local;
        li.children[1].textContent = `${nome}${d.parcelas > 1 ? ` · parcela ${n}/${d.parcelas}` : ""}`;
        li.children[2].textContent = moeda(valor);
        ul.appendChild(li);
      });
      faturas.appendChild(fat);
    });
    bloco.querySelector(".det").textContent = partes.join(" · ");
    el.appendChild(bloco);
  });
}

function renderLista(lista) {
  const busca = $("busca").value.trim().toLowerCase();
  const cat = $("filtroCategoria").value;
  const pessoa = $("filtroPessoa").value;
  const status = $("filtroStatus").value;

  const itens = lista
    .filter((d) => !busca || `${d.local} ${d.descricao} ${d.cartao} ${d.observacoes}`.toLowerCase().includes(busca))
    .filter((d) => !cat || d.categoria === cat)
    .filter((d) => !pessoa || d.pessoa === pessoa)
    .filter((d) => !status || (status === "lancado" ? d.lancado : !d.lancado))
    .sort((a, b) => b.data.localeCompare(a.data) || b.dataMensagem.localeCompare(a.dataMensagem));

  const ul = $("lista");
  ul.innerHTML = "";
  itens.forEach((d) => {
    const li = document.createElement("li");
    li.className = "item" + (d.lancado ? " lancado" : "");
    li.innerHTML = `
      <details>
        <summary>
          <span class="status" aria-hidden="true"></span>
          <span class="desc"><span class="t"></span><small></small></span>
          <span class="valor"></span>
        </summary>
        <dl class="detalhes"></dl>
      </details>`;
    li.querySelector(".status").textContent = d.lancado ? "✓" : "•";
    li.querySelector(".status").title = d.lancado ? "Já lançado" : "Falta lançar";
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
    if (!d.lancado) tag("falta lançar", "pendente");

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
    ul.appendChild(li);
  });
  $("vazio").hidden = itens.length > 0;
  $("vazio").textContent = lista.length ? "Nenhuma despesa encontrada com esses filtros." : "Nenhuma despesa neste mês.";
}

function preencherFiltros() {
  const cat = $("filtroCategoria");
  const pes = $("filtroPessoa");
  cat.length = 1;
  pes.length = 1;
  CATEGORIAS.forEach((c) => cat.add(new Option(c, c)));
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
  ultimaCarga = Date.now();
  carregarDados(json);

  let quando = "";
  try {
    const r = await fetch(`${ARQUIVO_DATA}?t=${Date.now()}`, { cache: "no-store" });
    if (r.ok) quando = (await r.text()).trim();
  } catch (_) { /* sem data: tudo bem */ }
  $("origem").textContent = quando ? `Atualizado pelo Mac em ${quando}` : "Dados publicados pelo Mac";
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

// ---------- Navegação e filtros ----------
$("mesAnterior").addEventListener("click", () => { mesSelecionado = deslocarMes(mesSelecionado, -1); render(); });
$("mesProximo").addEventListener("click", () => { mesSelecionado = deslocarMes(mesSelecionado, 1); render(); });
["busca", "filtroCategoria", "filtroPessoa", "filtroStatus", "fluxoAnteriores"].forEach((id) => $(id).addEventListener("input", render));

// ---------- Exportar ----------
$("btnExportar").addEventListener("click", () => {
  const esc = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const linhas = [["Data", "Local", "Descrição", "Categoria", "Valor", "Moeda", "Parcelas", "Cartão", "Pessoa", "Lançado"].join(";")];
  doMes(mesSelecionado)
    .sort((a, b) => a.data.localeCompare(b.data))
    .forEach((d) => linhas.push([
      formatarData(d.data), esc(d.local), esc(d.descricao), esc(d.categoria),
      d.valor === null ? "" : d.valor.toFixed(2).replace(".", ","), d.moeda, d.parcelas,
      esc(d.cartao), esc(d.pessoa), d.lancado ? "Sim" : "Não",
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
