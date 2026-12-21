#!/usr/bin/env node
/**
 * Coletor automático de dados oficiais da Câmara Municipal de Santarém-PA
 * Fonte: API REST oficial do SAPL (https://sapl.santarem.pa.leg.br/api/)
 *
 * Gera arquivos JSON leves e prontos para publicação estática (GitHub Pages / Blogger)
 * na pasta `docs/data/`.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.join(ROOT_DIR, 'docs', 'data');
const VEREADOR_DIR = path.join(OUT_DIR, 'vereador');

// Votos oficiais nas Eleições Municipais 2024 (fonte: TSE - resultados.tse.jus.br, Santarém-PA 05355)
// Usado como fallback oficial apenas quando o campo `votos_recebidos` do mandato está vazio no SAPL.
const VOTOS_TSE_2024_FALLBACK = {
  110: 5107, // ALEXANDRE MADURO
  118: 2281, // BIGA KALAHARE
  112: 2607, // ELIELTON LIRA
  108: 3061, // ENFª. ALBA LEAL
  116: 2184, // ENF. MURILO TOLENTINO
  9: 3492,   // ERASMO MAIA
  107: 3519, // ERLON ROCHA
  6: 2371,   // GERLANDE CASTRO
  97: 4977,  // JANDEILSON
  103: 1497, // MANO DADAI
  179: 2704  // SÉRGIO PEREIRA
};

const API_BASE = 'https://sapl.santarem.pa.leg.br/api';
const SAPL_WEB = 'https://sapl.santarem.pa.leg.br';
const LEGISLATURA_ID = 22; // 20ª Legislatura (2025 - 2028)
const ANO_ATUAL = Math.min(2028, Math.max(2025, new Date().getFullYear()));
const ANOS = Array.from({ length: ANO_ATUAL - 2025 + 1 }, (_, i) => 2025 + i);
const CONCURRENCY = 6;

function toHttps(url) {
  if (!url || typeof url !== 'string') return null;
  return url.replace(/^http:\/\//i, 'https://');
}

function normalizarTexto(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const RE_HOMENAGEM = /\b(voto de aplauso|aplausos|parabens|parabeniz|congratulac|voto de pesar|nota de pesar|manifestacao de pesar|pesar pelo falecimento|condolencias|homenag|titulo honorifico|titulo de cidadao|cidadao de santarem|cidada de santarem|honra ao merito|medalha|comenda|outorga o titulo|denomina|denominacao de|da o nome de|da denominacao|nome de rua|passa a denominar|altera a denominacao|dia municipal|semana municipal|mes municipal|calendario oficial|data comemorativa|institui o dia|institui a semana|sessao especial.*alus|alusiv[ao] ao dia)\b/;
const RE_PERGUNTA_COBRANCA = /\b(solicita informacoes|requer informacoes|pedido de informacao|pedidos de informacao|esclarecimentos|prestacao de contas|copia do contrato|copia de contrato|relatorio detalhado|fiscalizacao|auditoria|audiencia publica|convocacao|explicacoes|informe sobre|informar sobre|motivo pelo qual|cronograma de|previsao de inicio|previsao para|transparencia|orcamento executado)\b/;
const RE_PEDIDO_OBRA = /\b(requer a seminfra|requer a semed|requer a semsa|requer a semap|requer a smt|requer a semma|requer a semtras|pavimentacao|asfalto|drenagem|terraplanagem|iluminacao publica|microssistema|escola municipal|unidade basica de saude)\b/;

/**
 * Classificação única, determinística e auditável (ordem de prioridade 1 -> 5):
 * 1. homenagens
 * 2. perguntas_cobrancas
 * 3. propostas_lei
 * 4. melhorias_bairros
 * 5. outros
 */
function classificarProposta(tipoSigla, ementa) {
  const s = String(tipoSigla || '').toUpperCase();
  const txt = normalizarTexto(ementa);
  if (s === 'MOC' || s === 'MOÇ' || (['PLO', 'PDL', 'REQ', 'IND', 'PRE'].includes(s) && RE_HOMENAGEM.test(txt))) {
    return 'homenagens';
  }
  if (s === 'PED' || s === 'PINF' || ((s === 'REQ' || s === 'IND') && RE_PERGUNTA_COBRANCA.test(txt))) {
    return 'perguntas_cobrancas';
  }
  if (['PLO', 'PLC', 'PELO', 'PRE', 'EMEND', 'PDL'].includes(s)) {
    return 'propostas_lei';
  }
  if (s === 'REQ' || s === 'IND' || RE_PEDIDO_OBRA.test(txt)) {
    return 'melhorias_bairros';
  }
  return 'outros';
}

function normUpper(str) {
  return String(str || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function extrairRua(ementa) {
  const txt = normUpper(ementa)
    .replace(/\b(PROF|DR|DRA|ENG|PRES|GEN|CEL|MAL|PE|STA|STO|NS|SR|SRA|DEP|VER|GOV|SEN)\.\s*/g, '$1 ');
  const re = /\b(RUA|AVENIDA|AV\.?|TRAVESSA|TRAV\.?|TV\.?|ALAMEDA|RODOVIA|ROD\.?|ESTRADA|RAMAL|BECO)\s+([A-Z0-9][A-Z0-9\sºª\/\-]{2,52}?)(?=\s*(?:,|;|–|\s-\s|\(|\bENTRE\b|\bNO\s+BAIRRO\b|\bBAIRRO\b|\bNA\s+COMUNIDADE\b|\bCOMUNIDADE\b|\bEM\s+TODA\b|\bNO\s+TRECHO\b|\bTRECHO\b|\bPERIMETRO\b|\bLOCALIZAD|\bSITUAD|\bAUTORIA\b|\bPROXIMO\b|\bEM\s+FRENTE\b|\bESQUINA\b|\bATE\s+A\b|\bCOM\s+A\b|\bNA\s+ALTURA\b|\bSENTIDO\b|\bNO\s+MUNICIPIO\b|\bEM\s+SANTAREM\b|\bSANTAREM\b|\.|$))/;
  const m = txt.match(re);
  if (!m) return null;
  let prefix = m[1].replace(/\.$/, '');
  if (prefix === 'AVENIDA' || prefix === 'AV') prefix = 'AV.';
  else if (prefix === 'TRAVESSA' || prefix === 'TRAV' || prefix === 'TV') prefix = 'TRAV.';
  else if (prefix === 'RODOVIA' || prefix === 'ROD') prefix = 'ROD.';
  const nome = m[2]
    .replace(/\s+/g, ' ')
    .replace(/[\s\-\.,;:/]+$/, '')
    .replace(/\b(DA|DE|DO|DAS|DOS|NA|NO|E|EM|A|O)$/, '')
    .trim();
  if (nome.length < 3 || /^\d+$/.test(nome)) return null;
  if (/^(DO BAIRRO|DA COMUNIDADE|DO MUNICIPIO|PRINCIPAL|PUBLICA|VICINAL|SEM NOME|S\/N|PROF|DR|ENG)$/.test(nome)) return null;
  return `${prefix} ${nome}`;
}

function extrairBairro(ementa) {
  const txt = normUpper(ementa);
  const m = txt.match(/\b(?:BAIRRO|COMUNIDADE|RESIDENCIAL)\s+(?:DO\s+|DA\s+|DE\s+)?([A-Z0-9][A-Z0-9\s\-]{2,36}?)(?=\s*(?:,|;|–|\s-\s|\(|\bREGIAO\b|\bZONA\b|\bNO\s+MUNICIPIO\b|\bEM\s+SANTAREM\b|\bSANTAREM\b|\bAUTORIA\b|\bLOCALIZAD|\bNA\s+AREA\b|\.|$))/);
  if (!m) return null;
  const b = m[1].replace(/[\s\-\.,;:/]+$/, '').trim();
  if (b.length < 3 || /^(DO|DA|DE|EM|NO|NA)$/.test(b)) return null;
  return b;
}

function classificarServico(ementa) {
  const t = normUpper(ementa);
  if (/\b(ILUMINACAO|LUMINARIA|LAMPADA|POSTE|LED|BRACO DE LUZ|ENERGIA ELETRICA)\b/.test(t)) return 'Iluminação pública';
  if (/\b(DRENAGEM|BUEIRO|BOCA DE LOBO|ALAGAMENTO|AGUA SERVIDA|GALERIA|SARJETA|MEIO[\s\-]FIO|ESGOTO|CANALETA|VALA)\b/.test(t)) return 'Drenagem e saneamento';
  if (/\b(ASFALT|PAVIMENT|TAPA[\s\-]BURACO|BURACO|RECUPERACAO|TERRAPLANAGEM|PICARR|EMBLOQUET|BLOQUETE|CALCAMENTO|MANUTENCAO|RECAPEAMENTO|NIVELAMENTO|COMPACTACAO|CALCADA)\b/.test(t)) return 'Asfalto e recuperação de via';
  if (/\b(ABASTECIMENTO DE AGUA|MICROSSISTEMA|POCO ARTESIANO|CAIXA D|REDE DE AGUA|AGUA POTAVEL|COSANPA)\b/.test(t)) return 'Água e abastecimento';
  if (/\b(LIMPEZA|CAPINA|ROCAGEM|PODA|ENTULHO|COLETA DE LIXO|LIXO|DESOBSTRUCAO|TERRENO BALDIO)\b/.test(t)) return 'Limpeza, capina e poda';
  if (/\b(SINALIZACAO|SEMAFORO|LOMBADA|REDUTOR DE VELOCIDADE|FAIXA DE PEDESTRE|FAIXA ELEVADA|ROTATORIA|TRANSITO|PONTO DE ONIBUS|PARADA DE ONIBUS|ABRIGO DE PASSAGEIRO|CICLOVIA|ESTACIONAMENTO)\b/.test(t)) return 'Trânsito e sinalização';
  if (/\b(UNIDADE BASICA DE SAUDE|UBS|POSTO DE SAUDE|AMBULANCIA|MEDICAMENTO|SAUDE)\b/.test(t)) return 'Saúde';
  if (/\b(ESCOLA|CRECHE|CEMEI|QUADRA ESCOLAR|MERENDA|EDUCACAO)\b/.test(t)) return 'Educação e escolas';
  if (/\b(PRACA|CAMPO DE FUTEBOL|QUADRA POLIESPORTIVA|PARQUE|ACADEMIA AO AR LIVRE)\b/.test(t)) return 'Praças e lazer';
  return 'Outros serviços';
}

async function fetchJson(url, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Vereadores-STM-Transparencia/1.0'
        }
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} em ${url}`);
      }
      return await res.json();
    } catch (err) {
      if (attempt === retries) throw err;
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
}

async function fetchAllPages(endpointPath, queryParams = '') {
  const results = [];
  let page = 1;
  while (true) {
    const sep = queryParams ? `&${queryParams}` : '';
    const url = `${API_BASE}/${endpointPath}/?page=${page}&page_size=100${sep}`;
    const data = await fetchJson(url);
    if (Array.isArray(data.results)) {
      results.push(...data.results);
    }
    if (!data.pagination?.links?.next) break;
    page++;
  }
  return results;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const i = idx++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function main() {
  const startedAt = Date.now();
  console.log('==> Iniciando coleta oficial no SAPL Santarém-PA...');

  await fs.mkdir(VEREADOR_DIR, { recursive: true });

  // 1. Cadastros base
  console.log('1/6 Baixando legislatura, mandatos, partidos, filiações, tipos e autores...');
  const [
    legislatura,
    mandatos,
    partidos,
    filiacoes,
    tiposMateria,
    autores,
    tiposJustificativa,
    tiposAfastamento
  ] = await Promise.all([
    fetchJson(`${API_BASE}/parlamentares/legislatura/${LEGISLATURA_ID}/`),
    fetchAllPages('parlamentares/mandato', `legislatura=${LEGISLATURA_ID}`),
    fetchAllPages('parlamentares/partido'),
    fetchAllPages('parlamentares/filiacao'),
    fetchAllPages('materia/tipomaterialegislativa'),
    fetchAllPages('base/autor'),
    fetchAllPages('sessao/tipojustificativa'),
    fetchAllPages('parlamentares/tipoafastamento')
  ]);

  const partidoById = new Map(partidos.map((p) => [p.id, p]));
  const tipoMateriaById = new Map(tiposMateria.map((t) => [t.id, t]));
  const tipoJustById = new Map(tiposJustificativa.map((t) => [t.id, t]));
  const tipoAfastById = new Map(tiposAfastamento.map((t) => [t.id, t]));

  // Mapeia autor.id -> parlamentar.id (tipo 1 = Parlamentar)
  const autorIdToParlamentarId = new Map();
  for (const a of autores) {
    if (a.tipo === 1 && a.object_id) {
      autorIdToParlamentarId.set(a.id, a.object_id);
    }
  }

  // 2. Detalhes dos vereadores da 20ª Legislatura
  const parlamentarIds = [...new Set(mandatos.map((m) => m.parlamentar))];
  console.log(`2/6 Baixando perfis de ${parlamentarIds.length} vereadores...`);
  const parlamentaresRaw = await mapLimit(parlamentarIds, CONCURRENCY, (id) =>
    fetchJson(`${API_BASE}/parlamentares/parlamentar/${id}/`)
  );

  // Filiação mais recente/ativa de cada parlamentar
  const filiacoesByParl = new Map();
  for (const f of filiacoes) {
    if (!filiacoesByParl.has(f.parlamentar)) filiacoesByParl.set(f.parlamentar, []);
    filiacoesByParl.get(f.parlamentar).push(f);
  }
  function getPartidoAtual(parlId) {
    const list = filiacoesByParl.get(parlId) || [];
    if (!list.length) return { sigla: 'S/P', nome: 'Sem partido registrado' };
    const ativas = list.filter((f) => !f.data_desfiliacao);
    const pool = ativas.length ? ativas : list;
    pool.sort((a, b) => (b.data || '').localeCompare(a.data || ''));
    const part = partidoById.get(pool[0].partido);
    return part
      ? { sigla: part.sigla, nome: part.nome }
      : { sigla: 'S/P', nome: 'Sem partido registrado' };
  }

  // Mandatos por parlamentar + detecção automática da data efetiva de licença (quando suplente assumiu)
  const mandatoByParl = new Map();
  for (const m of mandatos) {
    if (!mandatoByParl.has(m.parlamentar)) {
      mandatoByParl.set(m.parlamentar, m);
    }
  }

  function prevIsoDay(iso) {
    if (!iso || iso.length < 10) return iso;
    const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }

  // Se um parlamentar está inativo/licenciado mas data_fim_mandato ficou no fim da legislatura,
  // tenta localizar a data de entrada do suplente pela mesma portaria na observação do mandato.
  const fimEfetivoByParl = new Map();
  for (const p of parlamentaresRaw) {
    const m = mandatoByParl.get(p.id);
    let fimEf = m?.data_fim_mandato || '2028-12-31';
    if (!p.ativo && fimEf >= (legislatura.data_fim || '2028-12-31')) {
      const portMatch = (m?.observacao || '').match(/PORTARIA\s+N[º°]?\s*\d+\/\d{4}/i);
      if (portMatch) {
        const portTag = portMatch[0].toUpperCase().replace(/\s+/g, ' ');
        const suplente = mandatos.find(
          (other) =>
            other.parlamentar !== p.id &&
            other.data_inicio_mandato &&
            other.data_inicio_mandato > (legislatura.data_inicio || '2025-01-01') &&
            (other.observacao || '').toUpperCase().replace(/\s+/g, ' ').includes(portTag)
        );
        if (suplente?.data_inicio_mandato) {
          fimEf = prevIsoDay(suplente.data_inicio_mandato);
        }
      }
    }
    fimEfetivoByParl.set(p.id, fimEf);
  }

  // 3. Sessões plenárias (2025 e 2026) + Presenças e Justificativas por sessão
  console.log(`3/6 Baixando sessões plenárias de ${ANOS.join(', ')}...`);
  const sessoesPorAno = await Promise.all(
    ANOS.map((ano) => fetchAllPages('sessao/sessaoplenaria', `data_inicio__year=${ano}`))
  );
  const sessoes = sessoesPorAno
    .flat()
    .sort((a, b) => (b.data_inicio || '').localeCompare(a.data_inicio || ''));

  console.log(`4/6 Baixando presenças e justificativas de ${sessoes.length} sessões...`);
  const presencasPorSessao = await mapLimit(sessoes, CONCURRENCY, async (s) => {
    const [presSessao, presOrdem, justAus] = await Promise.all([
      fetchAllPages('sessao/sessaoplenariapresenca', `sessao_plenaria=${s.id}`),
      fetchAllPages('sessao/presencaordemdia', `sessao_plenaria=${s.id}`),
      fetchAllPages('sessao/justificativaausencia', `sessao_plenaria=${s.id}`)
    ]);
    return { sessao: s, presSessao, presOrdem, justAus };
  });

  // Contabiliza presença por vereador (considerando apenas sessões com registro de presença)
  const sessoesComRegistro = presencasPorSessao.filter(
    (x) => x.presSessao.length > 0 || x.presOrdem.length > 0 || x.justAus.length > 0
  );

  const presencaStats = new Map();
  for (const p of parlamentaresRaw) {
    presencaStats.set(p.id, {
      sessoes_elegiveis: 0,
      presencas_sessao: 0,
      presencas_ordem_dia: 0,
      faltas_justificadas: 0,
      faltas_nao_justificadas: 0,
      por_ano: Object.fromEntries(
        ANOS.map((ano) => [
          String(ano),
          {
            sessoes_elegiveis: 0,
            presencas_sessao: 0,
            presencas_ordem_dia: 0,
            faltas_justificadas: 0,
            faltas_nao_justificadas: 0
          }
        ])
      ),
      ultimas_justificativas: []
    });
  }

  for (const item of sessoesComRegistro) {
    const dataSessao = item.sessao.data_inicio || '';
    const anoStr = dataSessao.slice(0, 4);
    const setSessao = new Set(item.presSessao.map((r) => r.parlamentar));
    const setOrdem = new Set(item.presOrdem.map((r) => r.parlamentar));
    const mapJust = new Map();
    for (const j of item.justAus) {
      mapJust.set(j.parlamentar, j);
    }

    for (const p of parlamentaresRaw) {
      const m = mandatoByParl.get(p.id);
      const inicio = m?.data_inicio_mandato || '2025-01-01';
      const fim = fimEfetivoByParl.get(p.id) || m?.data_fim_mandato || '2028-12-31';
      if (dataSessao && (dataSessao < inicio || dataSessao > fim)) continue;

      const st = presencaStats.get(p.id);
      const stAno = st.por_ano[anoStr];

      st.sessoes_elegiveis++;
      if (stAno) stAno.sessoes_elegiveis++;

      const presenteAbertura = setSessao.has(p.id);
      const presenteOrdem = setOrdem.has(p.id);
      const presente = presenteAbertura || presenteOrdem;

      if (presenteAbertura) {
        st.presencas_sessao++;
        if (stAno) stAno.presencas_sessao++;
      }
      if (presenteOrdem) {
        st.presencas_ordem_dia++;
        if (stAno) stAno.presencas_ordem_dia++;
      }

      if (!presente) {
        const just = mapJust.get(p.id);
        if (just) {
          st.faltas_justificadas++;
          if (stAno) stAno.faltas_justificadas++;
          const tj = tipoJustById.get(just.tipo_ausencia);
          st.ultimas_justificativas.push({
            data: dataSessao,
            sessao: item.sessao.__str__,
            motivo: tj?.descricao || 'Justificada',
            observacao: (just.observacao || '').trim()
          });
        } else {
          st.faltas_nao_justificadas++;
          if (stAno) stAno.faltas_nao_justificadas++;
        }
      }
    }
  }

  // 4. Proposições (Matérias Legislativas de 2025 até ANO_ATUAL) + Normas Jurídicas (o que virou lei!)
  console.log(`5/6 Baixando matérias legislativas e normas jurídicas de ${ANOS.join(', ')}...`);
  const [materiasPorAno, normasPorAno] = await Promise.all([
    Promise.all(ANOS.map((ano) => fetchAllPages('materia/materialegislativa', `ano=${ano}`))),
    Promise.all(ANOS.map((ano) => fetchAllPages('norma/normajuridica', `ano=${ano}`)))
  ]);
  const materiasAll = materiasPorAno.flat();
  const normasAll = normasPorAno.flat();

  // Mapeia materia.id -> norma jurídica sancionada (o que efetivamente virou lei!)
  const normaByMateriaId = new Map();
  for (const n of normasAll) {
    if (n.materia && !normaByMateriaId.has(n.materia)) {
      normaByMateriaId.set(n.materia, {
        id: n.id,
        str: (n.__str__ || `Norma nº ${n.numero}/${n.ano}`).trim(),
        numero: n.numero,
        ano: n.ano,
        data: n.data || null,
        url: `${SAPL_WEB}/norma/${n.id}`
      });
    }
  }

  const materiasByParl = new Map(parlamentaresRaw.map((p) => [p.id, []]));
  const leisAnterioresByParl = new Map(parlamentaresRaw.map((p) => [p.id, []]));
  const parlIdSet = new Set(parlamentaresRaw.map((p) => p.id));
  const materiasAllIds = new Set(materiasAll.map((m) => m.id));

  // Leis sancionadas em 2025-2026 vindas de projetos protocolados em anos anteriores (< 2025)
  const normasMatAnteriores = [...normaByMateriaId.entries()].filter(([matId]) => !materiasAllIds.has(matId));
  for (const [matId, normaObj] of normasMatAnteriores) {
    try {
      const mat = await fetchJson(`${SAPL_API}/materia/materialegislativa/${matId}/`);
      if (!mat || !mat.id || (mat.ano && Number(mat.ano) >= ANOS[0])) continue;
      const autoresMat = Array.isArray(mat.autores) ? mat.autores : [];
      const parlAutoresUnicos = new Set();
      for (const aId of autoresMat) {
        const pId = autorIdToParlamentarId.get(aId);
        if (pId && parlIdSet.has(pId)) parlAutoresUnicos.add(pId);
      }
      if (!parlAutoresUnicos.size) continue;
      const tipoObj = tipoMateriaById.get(mat.tipo);
      const itemAnt = {
        id: mat.id,
        tipo_sigla: tipoObj?.sigla || 'MAT',
        tipo_descricao: tipoObj?.descricao || 'Matéria Legislativa',
        grupo: classificarProposta(tipoObj?.sigla || 'MAT', mat.ementa),
        numero: mat.numero,
        ano: mat.ano,
        data_apresentacao: mat.data_apresentacao || null,
        ementa: (mat.ementa || '').trim(),
        norma_str: normaObj.str,
        norma_ano: normaObj.ano,
        norma_data: normaObj.data,
        norma_url: normaObj.url,
        sapl_url: `${SAPL_WEB}/materia/${mat.id}`,
        pdf_url: toHttps(mat.texto_original)
      };
      for (const pId of parlAutoresUnicos) {
        leisAnterioresByParl.get(pId).push(itemAnt);
      }
    } catch {}
  }

  for (const mat of materiasAll) {
    const tipoObj = tipoMateriaById.get(mat.tipo);
    const autoresMat = Array.isArray(mat.autores) ? mat.autores : [];
    const parlAutoresUnicos = new Set();
    for (const aId of autoresMat) {
      const pId = autorIdToParlamentarId.get(aId);
      if (pId && parlIdSet.has(pId)) parlAutoresUnicos.add(pId);
    }
    if (!parlAutoresUnicos.size) continue;

    const normaObj = normaByMateriaId.get(mat.id) || null;
    const resumoMat = {
      id: mat.id,
      tipo_sigla: tipoObj?.sigla || 'MAT',
      tipo_descricao: tipoObj?.descricao || 'Matéria Legislativa',
      grupo: classificarProposta(tipoObj?.sigla || 'MAT', mat.ementa),
      numero: mat.numero,
      ano: mat.ano,
      data_apresentacao: mat.data_apresentacao || null,
      ementa: (mat.ementa || '').trim(),
      em_tramitacao: Boolean(mat.em_tramitacao),
      resultado: (mat.resultado || '').trim() || null,
      virou_lei: Boolean(normaObj),
      norma_str: normaObj?.str || null,
      norma_url: normaObj?.url || null,
      sapl_url: `${SAPL_WEB}/materia/${mat.id}`,
      pdf_url: toHttps(mat.texto_original)
    };

    for (const pId of parlAutoresUnicos) {
      materiasByParl.get(pId).push(resumoMat);
    }
  }

  // 5. Votações Nominais individuais (todos os votos nominais registrados no SAPL)
  console.log('6/6 Baixando votos nominais individuais...');
  const votosNominaisAll = await fetchAllPages('sessao/votoparlamentar');

  const parlById = new Map(parlamentaresRaw.map((p) => [p.id, p]));
  const votos20aMap = new Map(); // votacao_id -> { ... }

  for (const vp of votosNominaisAll) {
    const str = vp.__str__ || '';
    if (!str.includes('20ª Legislatura')) continue;

    const votacaoId = vp.votacao;
    if (!votos20aMap.has(votacaoId)) {
      // Extrai título limpo da matéria/sessão do __str__
      const semParl = str.replace(/\s*-\s*Parlamentar:.*$/, '').replace(/^Votação:\s*Ordem:\s*Ordem do Dia\/Expediente:\s*\d+\s*-\s*/, '');
      const [materiaESessao, resParte] = semParl.split(/\s*-\s*Votação:\s*/);
      const [materiaTitulo, sessaoTitulo] = (materiaESessao || '').split(/\s+em\s+/);
      const anoMatch = str.match(/de (202\d)/);

      votos20aMap.set(votacaoId, {
        votacao_id: votacaoId,
        ano: anoMatch ? Number(anoMatch[1]) : null,
        materia: (materiaTitulo || semParl).trim(),
        sessao: (sessaoTitulo || '').trim(),
        resultado: (resParte || '').trim(),
        votos: []
      });
    }

    const pObj = parlById.get(vp.parlamentar);
    const part = getPartidoAtual(vp.parlamentar);
    const nomeMatch = str.match(/Parlamentar:\s*(.+)$/);
    votos20aMap.get(votacaoId).votos.push({
      parlamentar_id: vp.parlamentar,
      nome_parlamentar: pObj?.nome_parlamentar || (nomeMatch ? nomeMatch[1].trim() : `ID ${vp.parlamentar}`),
      partido_sigla: part.sigla,
      voto: vp.voto
    });
  }

  const votacoesNominais = [...votos20aMap.values()]
    .sort((a, b) => b.votacao_id - a.votacao_id)
    .map((v) => ({
      ...v,
      votos: v.votos.sort((a, b) => a.nome_parlamentar.localeCompare(b.nome_parlamentar, 'pt-BR'))
    }));

  // Enriquece cada votação nominal com materia_id, link oficial no SAPL, ementa e PDF
  for (const vn of votacoesNominais) {
    try {
      const rv = await fetchJson(`${SAPL_API}/sessao/registrovotacao/${vn.votacao_id}/`);
      if (rv?.materia) {
        vn.materia_id = rv.materia;
        vn.sapl_url = `${SAPL_WEB}/materia/${rv.materia}`;
        const mat = await fetchJson(`${SAPL_API}/materia/materialegislativa/${rv.materia}/`);
        if (mat?.ementa) vn.ementa = String(mat.ementa).trim();
        if (mat?.texto_original) vn.pdf_url = toHttps(mat.texto_original);
      }
    } catch {}
  }

  // 6. Monta resumo por vereador + arquivos individuais
  const vereadoresResumo = [];

  for (const p of parlamentaresRaw) {
    const part = getPartidoAtual(p.id);
    const st = presencaStats.get(p.id);
    const mats = (materiasByParl.get(p.id) || []).sort((a, b) =>
      (b.data_apresentacao || '').localeCompare(a.data_apresentacao || '') || b.id - a.id
    );

    // Contagem de matérias por tipo, por grupo e por ano
    const tipoCount = new Map();
    const grupoCount = {
      melhorias_bairros: 0,
      perguntas_cobrancas: 0,
      homenagens: 0,
      propostas_lei: 0,
      outros: 0
    };
    const porAnoGrupo = Object.fromEntries(
      ANOS.map((a) => [
        String(a),
        { melhorias_bairros: 0, perguntas_cobrancas: 0, homenagens: 0, propostas_lei: 0, outros: 0 }
      ])
    );
    const anoMatCount = Object.fromEntries(ANOS.map((a) => [String(a), 0]));
    for (const m of mats) {
      const key = `${m.tipo_sigla}|${m.tipo_descricao}`;
      tipoCount.set(key, (tipoCount.get(key) || 0) + 1);
      const g = m.grupo || classificarProposta(m.tipo_sigla, m.ementa);
      grupoCount[g] = (grupoCount[g] || 0) + 1;
      if (anoMatCount[String(m.ano)] !== undefined) {
        anoMatCount[String(m.ano)]++;
        porAnoGrupo[String(m.ano)][g] = (porAnoGrupo[String(m.ano)][g] || 0) + 1;
      }
    }
    const porTipo = [...tipoCount.entries()]
      .map(([k, total]) => {
        const [sigla, descricao] = k.split('|');
        return { sigla, descricao, total };
      })
      .sort((a, b) => b.total - a.total);

    // Votos nominais deste vereador
    const meusVotos = [];
    let vSim = 0;
    let vNao = 0;
    let vAbst = 0;
    let vOutro = 0;
    for (const vn of votacoesNominais) {
      const reg = vn.votos.find((x) => x.parlamentar_id === p.id);
      if (reg) {
        meusVotos.push({
          votacao_id: vn.votacao_id,
          ano: vn.ano,
          materia: vn.materia,
          sessao: vn.sessao,
          resultado: vn.resultado,
          voto: reg.voto
        });
        const vl = (reg.voto || '').toLowerCase();
        if (vl === 'sim') vSim++;
        else if (vl === 'não' || vl === 'nao') vNao++;
        else if (vl.includes('absten')) vAbst++;
        else vOutro++;
      }
    }

    const presencasEfetivas = Math.max(st.presencas_sessao, st.presencas_ordem_dia);
    const taxaPct =
      st.sessoes_elegiveis > 0
        ? Number(((presencasEfetivas / st.sessoes_elegiveis) * 100).toFixed(1))
        : 0;

    const mObj = mandatoByParl.get(p.id);
    const tipoAfast = mObj?.tipo_afastamento ? tipoAfastById.get(mObj.tipo_afastamento) : null;
    const inicioMandato = mObj?.data_inicio_mandato || null;
    const fimEfetivo = fimEfetivoByParl.get(p.id) || null;
    const ehSuplenteEmExercicio = Boolean(
      p.ativo && inicioMandato && inicioMandato > (legislatura.data_inicio || '2025-01-01')
    );

    let statusSituacao = 'Em exercício';
    if (!p.ativo) {
      if (tipoAfast?.descricao) {
        const desc = tipoAfast.descricao.trim();
        if (/secret[aá]rio\s+estadual/i.test(desc)) statusSituacao = 'Licenciado (Secretário Estadual)';
        else if (/secret[aá]rio\s+municipal/i.test(desc)) statusSituacao = 'Licenciado (Secretário Municipal)';
        else if (tipoAfast.indicador === 'A') statusSituacao = `Licenciado (${desc})`;
        else statusSituacao = desc;
      } else {
        statusSituacao = 'Licenciado / Inativo';
      }
    } else if (ehSuplenteEmExercicio) {
      statusSituacao = 'Em exercício (Suplente)';
    }

    const resumoObj = {
      id: p.id,
      nome_parlamentar: p.nome_parlamentar,
      nome_completo: p.nome_completo,
      ativo: Boolean(p.ativo),
      status_situacao: statusSituacao,
      motivo_afastamento: tipoAfast?.descricao || null,
      data_inicio_mandato: inicioMandato,
      data_fim_efetivo: !p.ativo ? fimEfetivo : null,
      observacao_mandato: (mObj?.observacao || '').trim() || null,
      votos_2024: (mObj?.votos_recebidos && Number(mObj.votos_recebidos) > 0)
        ? Number(mObj.votos_recebidos)
        : (VOTOS_TSE_2024_FALLBACK[p.id] || null),
      partido_sigla: part.sigla,
      partido_nome: part.nome,
      foto_url: toHttps(p.fotografia),
      sapl_url: `${SAPL_WEB}/parlamentar/${p.id}`,
      presenca: {
        sessoes_elegiveis: st.sessoes_elegiveis,
        presencas_sessao: st.presencas_sessao,
        presencas_ordem_dia: st.presencas_ordem_dia,
        faltas_justificadas: st.faltas_justificadas,
        faltas_nao_justificadas: st.faltas_nao_justificadas,
        taxa_presenca_pct: taxaPct,
        por_ano: st.por_ano
      },
      proposicoes: {
        total: mats.length,
        viraram_lei: mats.filter((m) => m.grupo === 'propostas_lei' && m.virou_lei).length,
        homenagens_sancionadas: mats.filter((m) => m.grupo !== 'propostas_lei' && m.virou_lei).length,
        leis_projetos_anteriores_qtd: (leisAnterioresByParl.get(p.id) || []).length,
        por_ano: anoMatCount,
        por_grupo: grupoCount,
        por_ano_grupo: porAnoGrupo,
        por_tipo: porTipo
      },
      votacoes_nominais: {
        total: meusVotos.length,
        sim: vSim,
        nao: vNao,
        abstencao: vAbst,
        outro: vOutro
      }
    };

    vereadoresResumo.push(resumoObj);

    // Arquivo individual detalhado do vereador
    const detalheObj = {
      ...resumoObj,
      biografia: (p.biografia || '').trim() || null,
      email: p.email || null,
      telefone: p.telefone || null,
      ultimas_justificativas: st.ultimas_justificativas.slice(0, 30),
      votos_nominais_lista: meusVotos,
      leis_projetos_anteriores: (leisAnterioresByParl.get(p.id) || []).sort((a, b) =>
        (b.norma_data || '').localeCompare(a.norma_data || '') || b.id - a.id
      ),
      proposicoes_lista: mats
    };

    await fs.writeFile(
      path.join(VEREADOR_DIR, `${p.id}.json`),
      JSON.stringify(detalheObj),
      'utf8'
    );
  }

  vereadoresResumo.sort((a, b) => {
    if (a.ativo !== b.ativo) return a.ativo ? -1 : 1;
    return a.nome_parlamentar.localeCompare(b.nome_parlamentar, 'pt-BR');
  });

  const now = new Date();
  const atualizadoBr = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short'
  }).format(now);

  const resumoFinal = {
    atualizado_em_iso: now.toISOString(),
    atualizado_em_br: atualizadoBr,
    fonte: {
      nome: 'SAPL - Câmara Municipal de Santarém-PA',
      url: SAPL_WEB,
      api: API_BASE
    },
    legislatura: {
      id: legislatura.id,
      numero: legislatura.numero,
      descricao: legislatura.__str__,
      data_inicio: legislatura.data_inicio,
      data_fim: legislatura.data_fim
    },
    anos_coletados: ANOS,
    totais: {
      vereadores_ativos: vereadoresResumo.filter((v) => v.ativo).length,
      total_mandatos: vereadoresResumo.length,
      sessoes_total: sessoes.length,
      sessoes_com_presenca: sessoesComRegistro.length,
      sessoes_por_ano: Object.fromEntries(
        ANOS.map((a) => [String(a), sessoes.filter((s) => (s.data_inicio || '').startsWith(String(a))).length])
      ),
      materias_camara_total: materiasAll.length,
      votacoes_nominais_20a: votacoesNominais.length
    },
    nota_transparencia:
      'Todos os dados são coletados automaticamente do site oficial do SAPL da Câmara Municipal de Santarém. Na Câmara de Santarém, a maioria das votações em plenário é simbólica (registra apenas o placar agregado, sem voto nominal por vereador). Por isso, a aba de votações exibe exclusivamente as votações nominais oficiais com voto individual registrado no sistema.',
    vereadores: vereadoresResumo
  };

  // Lê o resumo anterior ANTES de gravar o novo (necessário para o histórico real de mudanças)
  let prevResumoSnapshot = null;
  try {
    prevResumoSnapshot = JSON.parse(await fs.readFile(path.join(OUT_DIR, 'resumo.json'), 'utf8'));
  } catch {}

  await fs.writeFile(
    path.join(OUT_DIR, 'resumo.json'),
    JSON.stringify(resumoFinal, null, 2),
    'utf8'
  );
  await fs.writeFile(
    path.join(OUT_DIR, 'votacoes_nominais.json'),
    JSON.stringify(votacoesNominais, null, 2),
    'utf8'
  );

  // 7. Gera índice de busca por bairro/rua e cruzamento de pedidos repetidos
  const gruposRepetidos = new Map();
  const todosPedidosIndex = new Map();
  for (const p of parlamentaresRaw) {
    const part = getPartidoAtual(p.id);
    const lbl = `${p.nome_parlamentar} (${part.sigla})`;
    for (const mat of materiasByParl.get(p.id) || []) {
      if (mat.grupo !== 'melhorias_bairros' && mat.grupo !== 'perguntas_cobrancas') continue;
      const rua = extrairRua(mat.ementa);
      const bairro = extrairBairro(mat.ementa);
      const servico = classificarServico(mat.ementa);

      if (!todosPedidosIndex.has(mat.id)) {
        todosPedidosIndex.set(mat.id, {
          id: mat.id,
          vereadores: [lbl],
          data: mat.data_apresentacao,
          tipo: mat.tipo_descricao,
          numero: mat.numero,
          ano: mat.ano,
          servico,
          rua,
          bairro,
          ementa: mat.ementa,
          sapl_url: mat.sapl_url,
          pdf_url: mat.pdf_url
        });
      } else {
        const ex = todosPedidosIndex.get(mat.id);
        if (!ex.vereadores.includes(lbl)) ex.vereadores.push(lbl);
      }

      if (!rua || servico === 'Outros serviços') continue;
      const key = `${rua}|||${servico}`;
      if (!gruposRepetidos.has(key)) {
        gruposRepetidos.set(key, { rua, servico, bairros: new Map(), byMatId: new Map() });
      }
      const g = gruposRepetidos.get(key);
      if (bairro) g.bairros.set(bairro, (g.bairros.get(bairro) || 0) + 1);
      if (!g.byMatId.has(mat.id)) {
        g.byMatId.set(mat.id, {
          id: mat.id,
          vereadores: [lbl],
          data: mat.data_apresentacao,
          numero: mat.numero,
          ano: mat.ano,
          tipo: mat.tipo_descricao,
          ementa: mat.ementa,
          sapl_url: mat.sapl_url,
          pdf_url: mat.pdf_url
        });
      } else {
        const ex = g.byMatId.get(mat.id);
        if (!ex.vereadores.includes(lbl)) ex.vereadores.push(lbl);
      }
    }
  }

  const pedidosRepetidos = [];
  for (const g of gruposRepetidos.values()) {
    const unicos = [...g.byMatId.values()].sort((a, b) => (b.data || '').localeCompare(a.data || ''));
    if (unicos.length >= 2) {
      const bairroPrincipal = [...g.bairros.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
      pedidosRepetidos.push({
        rua: g.rua,
        bairro: bairroPrincipal,
        servico: g.servico,
        total: unicos.length,
        primeira_data: unicos[unicos.length - 1].data,
        ultima_data: unicos[0].data,
        pedidos: unicos
      });
    }
  }
  pedidosRepetidos.sort((a, b) => b.total - a.total || (b.ultima_data || '').localeCompare(a.ultima_data || ''));
  const pedidosBairros = [...todosPedidosIndex.values()].sort((a, b) => (b.data || '').localeCompare(a.data || ''));

  // Resumo leve de serviços, bairros e grupos para carregamento instantâneo na home
  const servMap = new Map();
  const bairroMap = new Map();
  for (const p of pedidosBairros) {
    if (p.servico && p.servico !== 'Outros serviços') {
      servMap.set(p.servico, (servMap.get(p.servico) || 0) + 1);
    }
    if (p.bairro) {
      bairroMap.set(p.bairro, (bairroMap.get(p.bairro) || 0) + 1);
    }
  }
  const totaisGrupos = { melhorias_bairros: 0, perguntas_cobrancas: 0, homenagens: 0, propostas_lei: 0, outros: 0 };
  for (const vr of vereadoresResumo) {
    for (const k of Object.keys(totaisGrupos)) {
      totaisGrupos[k] += vr.proposicoes.por_grupo?.[k] || 0;
    }
  }
  resumoFinal.totais.proposicoes_por_grupo = totaisGrupos;
  resumoFinal.resumo_bairros = {
    total_pedidos: pedidosBairros.length,
    total_repetidos: pedidosRepetidos.length,
    top_servicos: [...servMap.entries()].map(([nome, total]) => ({ nome, total })).sort((a, b) => b.total - a.total).slice(0, 6),
    top_bairros: [...bairroMap.entries()].map(([nome, total]) => ({ nome, total })).sort((a, b) => b.total - a.total).slice(0, 12),
    top_repetidos: pedidosRepetidos.slice(0, 5).map((r) => ({
      rua: r.rua,
      bairro: r.bairro,
      servico: r.servico,
      total: r.total,
      primeira_data: r.primeira_data,
      ultima_data: r.ultima_data
    }))
  };

  // Evolução mensal e lista única de Projetos de Lei
  const MESES_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const mensalMap = new Map();
  const plsById = new Map();
  for (const p of parlamentaresRaw) {
    const part = getPartidoAtual(p.id);
    const lbl = `${p.nome_parlamentar} (${part.sigla})`;
    for (const mat of materiasByParl.get(p.id) || []) {
      const g = mat.grupo || 'outros';
      const dt = mat.data_apresentacao || '';
      if (dt.length >= 7) {
        const ym = dt.slice(0, 7);
        if (!mensalMap.has(ym)) {
          mensalMap.set(ym, { ym, ids: new Set(), total: 0, bairros: 0, leis: 0, homenagens: 0, cobrancas: 0 });
        }
        const mObj = mensalMap.get(ym);
        if (!mObj.ids.has(mat.id)) {
          mObj.ids.add(mat.id);
          mObj.total++;
          if (g === 'melhorias_bairros') mObj.bairros++;
          else if (g === 'propostas_lei') mObj.leis++;
          else if (g === 'homenagens') mObj.homenagens++;
          else if (g === 'perguntas_cobrancas') mObj.cobrancas++;
        }
      }
      if (g === 'propostas_lei') {
        if (!plsById.has(mat.id)) {
          plsById.set(mat.id, {
            id: mat.id,
            tipo: mat.tipo_descricao,
            sigla: mat.tipo_sigla,
            numero: mat.numero,
            ano: mat.ano,
            data: mat.data_apresentacao,
            ementa: mat.ementa,
            em_tramitacao: Boolean(mat.em_tramitacao),
            resultado: mat.resultado || null,
            virou_lei: Boolean(mat.virou_lei),
            norma_str: mat.norma_str || null,
            norma_url: mat.norma_url || null,
            vereadores: [lbl],
            sapl_url: mat.sapl_url,
            pdf_url: mat.pdf_url
          });
        } else {
          const ex = plsById.get(mat.id);
          if (!ex.vereadores.includes(lbl)) ex.vereadores.push(lbl);
        }
      }
    }
  }
  resumoFinal.evolucao_mensal = [...mensalMap.values()]
    .sort((a, b) => a.ym.localeCompare(b.ym))
    .map((m) => {
      const [ano, mes] = m.ym.split('-');
      return { ym: m.ym, label: `${MESES_PT[Number(mes) - 1]}/${ano.slice(2)}`, ano: Number(ano), total: m.total, bairros: m.bairros, leis: m.leis, homenagens: m.homenagens, cobrancas: m.cobrancas };
    });
  const projetosLeiLista = [...plsById.values()].sort((a, b) => (b.data || '').localeCompare(a.data || '') || b.id - a.id);
  const viraramLei = projetosLeiLista.filter((x) => x.virou_lei).length;
  const emTramitacao = projetosLeiLista.filter((x) => !x.virou_lei && x.em_tramitacao).length;
  resumoFinal.projetos_lei_resumo = {
    total_unicos: projetosLeiLista.length,
    viraram_lei: viraramLei,
    em_tramitacao: emTramitacao,
    encerrados_ou_resultado: projetosLeiLista.length - viraramLei - emTramitacao
  };

  // Novidades recentes (últimos 7 dias a partir da data mais recente registrada no SAPL)
  const todasMatsUnicas = new Map();
  for (const p of parlamentaresRaw) {
    const part = getPartidoAtual(p.id);
    const lbl = `${p.nome_parlamentar} (${part.sigla})`;
    for (const mat of materiasByParl.get(p.id) || []) {
      if (!mat.data_apresentacao) continue;
      if (!todasMatsUnicas.has(mat.id)) {
        todasMatsUnicas.set(mat.id, {
          id: mat.id,
          data: mat.data_apresentacao,
          grupo: mat.grupo,
          tipo: mat.tipo_descricao,
          numero: mat.numero,
          ano: mat.ano,
          ementa: mat.ementa,
          virou_lei: Boolean(mat.virou_lei),
          norma_str: mat.norma_str || null,
          vereadores: [lbl],
          sapl_url: mat.sapl_url,
          pdf_url: mat.pdf_url
        });
      } else {
        const ex = todasMatsUnicas.get(mat.id);
        if (!ex.vereadores.includes(lbl)) ex.vereadores.push(lbl);
      }
    }
  }
  const ordenadasRecentes = [...todasMatsUnicas.values()].sort(
    (a, b) => (b.data || '').localeCompare(a.data || '') || b.id - a.id
  );
  const ultimaData = ordenadasRecentes[0]?.data || null;
  let recentes7d = [];
  if (ultimaData) {
    const dtFim = new Date(`${ultimaData}T12:00:00Z`);
    dtFim.setUTCDate(dtFim.getUTCDate() - 7);
    const corte = dtFim.toISOString().slice(0, 10);
    recentes7d = ordenadasRecentes.filter((m) => m.data >= corte);
    resumoFinal.novidades_recentes = {
      data_inicio: corte,
      data_fim: ultimaData,
      total: recentes7d.length,
      itens: recentes7d.slice(0, 12)
    };
  }

  // Gera histórico automático de atualizações (docs/data/changelog.json)
  try {
    const changelogPath = path.join(OUT_DIR, 'changelog.json');
    const prevResumo = prevResumoSnapshot;
    let changelog = { atualizado_em_br: resumoFinal.atualizado_em_br, historico: [] };
    try {
      const prevCl = JSON.parse(await fs.readFile(changelogPath, 'utf8'));
      if (Array.isArray(prevCl?.historico)) changelog.historico = prevCl.historico;
    } catch {}

    const deltas = {
      proposicoes: 0,
      sessoes: 0,
      viraram_lei: 0,
      votacoes: 0,
      contratos: 0,
      licitacoes: 0,
      diarias: 0,
      duodecimo_meses: 0
    };
    const detalhes = [];

    if (prevResumo) {
      const totPropsAtual = resumoFinal.vereadores.reduce((a, v) => a + (v.proposicoes?.total || 0), 0);
      const totPropsPrev = (prevResumo.vereadores || []).reduce((a, v) => a + (v.proposicoes?.total || 0), 0);
      deltas.proposicoes = Math.max(0, totPropsAtual - totPropsPrev);
      deltas.sessoes = Math.max(0, (resumoFinal.totais?.sessoes_com_presenca || 0) - (prevResumo.totais?.sessoes_com_presenca || 0));
      deltas.viraram_lei = Math.max(0, (resumoFinal.projetos_lei_resumo?.viraram_lei || 0) - (prevResumo.projetos_lei_resumo?.viraram_lei || 0));
      deltas.votacoes = Math.max(0, (resumoFinal.totais?.votacoes_nominais_20a || 0) - (prevResumo.totais?.votacoes_nominais_20a || 0));

      if (deltas.viraram_lei > 0) {
        detalhes.push(`${deltas.viraram_lei} ${deltas.viraram_lei === 1 ? 'novo projeto virou lei municipal' : 'novos projetos viraram lei municipal'}`);
      }
      if (deltas.proposicoes > 0) {
        const prevById = new Map((prevResumo.vereadores || []).map((v) => [v.id, v.proposicoes?.total || 0]));
        const porVer = resumoFinal.vereadores
          .map((v) => ({ nome: v.nome_parlamentar, diff: (v.proposicoes?.total || 0) - (prevById.get(v.id) || 0) }))
          .filter((x) => x.diff > 0)
          .sort((a, b) => b.diff - a.diff);
        const topStr = porVer.slice(0, 3).map((x) => `${x.nome} +${x.diff}`).join(', ');
        const resto = porVer.length > 3 ? ` e outros ${porVer.length - 3}` : '';
        detalhes.push(`${deltas.proposicoes} ${deltas.proposicoes === 1 ? 'nova proposição registrada' : 'novas proposições registradas'}${topStr ? ` (${topStr}${resto})` : ''}`);
      }
      if (deltas.sessoes > 0) {
        detalhes.push(`${deltas.sessoes} ${deltas.sessoes === 1 ? 'nova sessão plenária com presença registrada' : 'novas sessões plenárias com presença registrada'}`);
      }
      if (deltas.votacoes > 0) {
        detalhes.push(`${deltas.votacoes} ${deltas.votacoes === 1 ? 'nova votação nominal registrada' : 'novas votações nominais registradas'}`);
      }
    }

    const totalNovidades = deltas.proposicoes + deltas.sessoes + deltas.viraram_lei + deltas.votacoes;
    const entry = {
      data_iso: resumoFinal.atualizado_em_iso,
      data_br: resumoFinal.atualizado_em_br,
      total_novidades: totalNovidades,
      deltas,
      detalhes
    };
    changelog.atualizado_em_br = resumoFinal.atualizado_em_br;
    changelog.historico = [entry, ...changelog.historico].slice(0, 15);
    await fs.writeFile(changelogPath, JSON.stringify(changelog, null, 2), 'utf8');
  } catch (err) {
    console.warn('Aviso ao gravar changelog.json:', err.message);
  }

  await fs.writeFile(path.join(OUT_DIR, 'resumo.json'), JSON.stringify(resumoFinal, null, 2), 'utf8');
  await fs.writeFile(path.join(OUT_DIR, 'projetos_lei.json'), JSON.stringify(projetosLeiLista), 'utf8');
  await fs.writeFile(path.join(OUT_DIR, 'pedidos_bairros.json'), JSON.stringify(pedidosBairros), 'utf8');
  await fs.writeFile(path.join(OUT_DIR, 'pedidos_repetidos.json'), JSON.stringify(pedidosRepetidos), 'utf8');

  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\nConcluído em ${elapsed}s!`);
  console.log(`- Vereadores: ${vereadoresResumo.length} (${resumoFinal.totais.vereadores_ativos} ativos)`);
  console.log(`- Sessões 2025-2026: ${sessoes.length} (${sessoesComRegistro.length} com registro de presença)`);
  console.log(`- Matérias 2025-2026 analisadas: ${materiasAll.length}`);
  console.log(`- Votações nominais (20ª Leg): ${votacoesNominais.length}`);
  console.log(`- Arquivos salvos em: ${OUT_DIR}`);
}

main().catch((err) => {
  console.error('ERRO NA COLETA:', err);
  process.exit(1);
});
