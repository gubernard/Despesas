// Descriptografa o arquivo gerado no Mac por:
//   openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -md sha256 -salt
// Formato: "Salted__" (8 bytes) + sal (8 bytes) + dados cifrados.
// Chave (32 bytes) e IV (16 bytes) saem do PBKDF2-SHA256 da senha com o sal.
export const ITERACOES = 200000;

export async function descriptografar(bytes, senha) {
  const cab = new TextDecoder().decode(bytes.slice(0, 8));
  if (cab !== "Salted__") throw new Error("arquivo de dados em formato desconhecido");
  const sal = bytes.slice(8, 16);
  const cifrado = bytes.slice(16);

  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(senha), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: sal, iterations: ITERACOES }, base, 48 * 8));
  const chave = await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-CBC", false, ["decrypt"]);

  let claro;
  try {
    claro = await crypto.subtle.decrypt({ name: "AES-CBC", iv: bits.slice(32, 48) }, chave, cifrado);
  } catch (_) {
    throw new Error("senha incorreta");
  }
  try {
    return JSON.parse(new TextDecoder().decode(claro).replace(/^﻿/, ""));
  } catch (_) {
    throw new Error("senha incorreta");
  }
}

// Gera o mesmo formato do openssl (para os ajustes feitos no próprio dashboard)
export async function criptografar(obj, senha) {
  const sal = crypto.getRandomValues(new Uint8Array(8));
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(senha), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: sal, iterations: ITERACOES }, base, 48 * 8));
  const chave = await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-CBC", false, ["encrypt"]);
  const cifrado = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: bits.slice(32, 48) }, chave, new TextEncoder().encode(JSON.stringify(obj))));
  const saida = new Uint8Array(16 + cifrado.length);
  saida.set(new TextEncoder().encode("Salted__"), 0);
  saida.set(sal, 8);
  saida.set(cifrado, 16);
  return saida;
}
