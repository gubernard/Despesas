// Edições feitas no dashboard. Ficam em data/ajustes.enc (criptografado com a senha da
// casa), gravado direto no GitHub. Os arquivos do iCloud não são alterados: as edições
// são aplicadas por cima dos dados na hora de exibir e podem ser desfeitas.
import { criptografar, descriptografar } from "./cripto.js?v=9";

const REPO = "gubernard/Despesas";
const CAMINHO = "data/ajustes.enc";
const RAMO = "main";
const API = `https://api.github.com/repos/${REPO}/contents/${CAMINHO}`;
export const CHAVE_TOKEN = "despesas-github-token";
export const CHAVE_PESSOA = "despesas-pessoa";

export const vazio = () => ({ edicoes: {} });

const paraBase64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const deBase64 = (b64) => Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0));
const cabecalhos = (token) => ({
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${token}`,
  "X-GitHub-Api-Version": "2022-11-28",
});

// Lê os ajustes: pela API do GitHub (sempre atual) se houver token; senão, pelo site.
export async function lerAjustes(senha, token) {
  let bytes = null, sha = null;
  if (token) {
    const r = await fetch(`${API}?ref=${RAMO}&t=${Date.now()}`, { headers: cabecalhos(token), cache: "no-store" });
    if (r.status === 401 || r.status === 403) throw new Error("token do GitHub inválido ou sem permissão");
    if (r.ok) {
      // O "content" desta resposta pode vir convertido como se fosse texto (o GitHub
      // "corrige" a codificação de arquivos pequenos); os bytes exatos vêm do blob.
      sha = (await r.json()).sha;
      const rb = await fetch(`https://api.github.com/repos/${REPO}/git/blobs/${sha}`, { headers: cabecalhos(token), cache: "no-store" });
      if (!rb.ok) throw new Error(`GitHub respondeu ${rb.status}`);
      bytes = deBase64((await rb.json()).content);
    } else if (r.status !== 404) throw new Error(`GitHub respondeu ${r.status}`);
  } else {
    const r = await fetch(`${CAMINHO}?t=${Date.now()}`, { cache: "no-store" });
    if (r.ok) bytes = new Uint8Array(await r.arrayBuffer());
  }
  if (!bytes) return { ajustes: vazio(), sha };
  const ajustes = await descriptografar(bytes, senha);
  return { ajustes: { ...vazio(), ...ajustes }, sha };
}

async function gravar(ajustes, senha, token, sha, mensagem) {
  const conteudo = paraBase64(await criptografar(ajustes, senha));
  const r = await fetch(API, {
    method: "PUT",
    headers: { ...cabecalhos(token), "Content-Type": "application/json" },
    body: JSON.stringify({ message: mensagem, content: conteudo, branch: RAMO, ...(sha ? { sha } : {}) }),
  });
  if (r.status === 409 || r.status === 422) return { conflito: true };
  if (r.status === 401 || r.status === 403 || r.status === 404) throw new Error("o token do GitHub não tem permissão para gravar (Contents: Read and write no repositório Despesas)");
  if (!r.ok) throw new Error(`GitHub respondeu ${r.status}`);
  return { sha: (await r.json()).content.sha };
}

// Aplica a edição de um lançamento e grava. Se outra pessoa gravou ao mesmo tempo,
// relê o arquivo, reaplica só esta edição e tenta de novo.
export async function salvarEdicao(id, edicao, senha, token, estado) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const ajustes = structuredClone(estado.ajustes);
    if (edicao) ajustes.edicoes[id] = edicao; else delete ajustes.edicoes[id];
    const quem = edicao?.por || "dashboard";
    const r = await gravar(ajustes, senha, token, estado.sha, `Ajuste em lançamento (${quem})`);
    if (!r.conflito) return { ajustes, sha: r.sha };
    Object.assign(estado, await lerAjustes(senha, token));
  }
  throw new Error("outra pessoa está editando ao mesmo tempo; tente de novo");
}

// Campos que podem ser editados (nomes do arquivo de controle)
export const CAMPOS = ["data_compra", "local_compra", "descricao_compra", "categoria", "valor_total", "moeda",
  "parcelas", "banco_emissor", "forma_pagamento", "enviado_por", "lancado", "observacoes"];

export const valorDoCampo = (c, campo) =>
  campo === "banco_emissor" ? (c.cartao && c.cartao.banco_emissor) ?? null : c[campo] ?? null;

// Devolve o lançamento com as edições aplicadas (o original não é alterado)
export function aplicar(c, edicao) {
  if (!edicao) return c;
  const novo = { ...c };
  Object.entries(edicao.campos || {}).forEach(([campo, valor]) => {
    if (campo === "banco_emissor") novo.cartao = { ...(c.cartao || { bandeira: null, final: null }), banco_emissor: valor };
    else novo[campo] = valor;
  });
  return novo;
}
