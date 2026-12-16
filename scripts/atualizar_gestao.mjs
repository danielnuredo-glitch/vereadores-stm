#!/usr/bin/env node
/**
 * Coletor automático de dados de Gestão da Câmara Municipal de Santarém-PA
 * Fontes 100% oficiais:
 *  - Portal CR2 (https://www.portalcr2.com.br/entidade/cm-santarem):
 *      Repasses (Duodécimo), Contratos e Aditivos, Licitações e Dispensas, Diárias de Viagem
 *  - SAPL (https://sapl.santarem.pa.leg.br/api/):
 *      Mesa Diretora atual, Comissões Permanentes e Audiências Públicas
 *
 * Gera `docs/data/gestao.json` pronto para o site e para atualização diária no GitHub Actions.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT_DIR, 'docs', 'data', 'gestao.json');

const CR2_API = 'https://www.portalcr2.com.br/api/1.1/obj';
const SAPL_API = 'https://sapl.santarem.pa.leg.br/api';
const ANO_MIN = 2025;
const ANO_MAX = Math.min(2028, Math.max(2025, new Date().getFullYear()));

const CR2_MODULOS = {
  repasses: { key: 'MODULO', id: '1738148893186x937065177389775700' },
  contrato: { key: 'modulo', id: '1738148899133x131612120271990430' },
  licitacoes: { key: 'modulo', id: '1738148899125x123280425198646800' },
  diarias: { key: 'modulo', id: '1738148896175x226824012835402200' }
};

function toHttpsDoc(url) {
  if (!url || typeof url !== 'string') return null;
  if (url.startsWith('//')) return `https:${url}`;
  return url.replace(/^http:\/\//i, 'https://');
}

function isoDate(val) {
  if (!val || typeof val !== 'string') return null;
  return val.slice(0, 10);
}

function extractYear(obj, fallbackDateField) {
  const raw = obj.ano ? Number(String(obj.ano).slice(0, 4)) : null;
  if (raw && raw >= 2000 && raw <= 2100) return raw;
  const d = obj[fallbackDateField] || obj.data || obj['Created Date'] || '';
  const y = Number(String(d).slice(0, 4));
  return y >= 2000 && y <= 2100 ? y : null;
}

function isDeclaracaoNegativa(str) {
  const s = String(str || '').toLowerCase();
  return (
    s.includes('declaração') ||
    s.includes('declaracao') ||
    s.includes('não houve') ||
    s.includes('nao houve')
  );
}

function normDestino(dest) {
  const raw = String(dest || '').trim();
  if (!raw) return 'Não informado';
  const up = raw
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (up.includes('BELEM')) return 'Belém-PA';
  if (up.includes('BRASILIA')) return 'Brasília-DF';
  if (up.includes('ALTER DO CHAO')) return 'Alter do Chão';
  if (up.includes('MANAUS')) return 'Manaus-AM';
  if (up.includes('SAO PAULO')) return 'São Paulo-SP';
  if (up.includes('RIO DE JANEIRO')) return 'Rio de Janeiro-RJ';
  if (up.includes('ITAITUBA')) return 'Itaituba-PA';
  if (up.includes('MONTE ALEGRE')) return 'Monte Alegre-PA';
  if (up.includes('ALENQUER')) return 'Alenquer-PA';
  if (up.includes('ORIXIMINA')) return 'Oriximiná-PA';
  return raw.replace(/\s+/g, ' ').trim();
}

function normNomePessoa(nome) {
  return String(nome || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

async function fetchJson(url, retries = 3) {
  for (let i = 1; i <= retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'Vereadores-em-Dados-STM/1.0' }
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} em ${url}`);
      return await res.json();
    } catch (err) {
      if (i === retries) throw err;
      await new Promise((r) => setTimeout(r, 700 * i));
    }
  }
}

async function fetchAllCR2(type, modKey, modId) {
  const results = [];
  let cursor = 0;
  const constraints = encodeURIComponent(
    JSON.stringify([
      { key: modKey, constraint_type: 'equals', value: modId },
      { key: 'deletado', constraint_type: 'equals', value: false }
    ])
  );
  while (true) {
    const url = `${CR2_API}/${type}?limit=100&cursor=${cursor}&constraints=${constraints}`;
    const data = await fetchJson(url);
    const batch = data.response?.results || [];
    results.push(...batch);
    if (!data.response?.remaining || batch.length === 0) break;
    cursor += batch.length;
  }
  return results;
}

async function main() {
  console.log('==> Coletando dados oficiais de Gestão da Câmara (Portal CR2 + SAPL)...');

  const [repassesRaw, contratosRaw, licitacoesRaw, diariasRaw] = await Promise.all([
    fetchAllCR2('repasses', CR2_MODULOS.repasses.key, CR2_MODULOS.repasses.id),
    fetchAllCR2('contrato', CR2_MODULOS.contrato.key, CR2_MODULOS.contrato.id),
    fetchAllCR2('licitacoes', CR2_MODULOS.licitacoes.key, CR2_MODULOS.licitacoes.id),
    fetchAllCR2('diarias', CR2_MODULOS.diarias.key, CR2_MODULOS.diarias.id)
  ]);

  const MESES_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

  // 1. Repasses (Duodécimo) — 2025 até ANO_MAX
  const repasses = repassesRaw
    .map((r) => {
      const refDate = isoDate(r.mesEano) || isoDate(r.data);
      const ano = refDate ? Number(refDate.slice(0, 4)) : null;
      const mes = refDate ? Number(refDate.slice(5, 7)) : null;
      return {
        id: r._id,
        ano,
        mes,
        ym: ano && mes ? `${ano}-${String(mes).padStart(2, '0')}` : null,
        label: ano && mes ? `${MESES_PT[mes - 1]}/${String(ano).slice(2)}` : r.descricao || '—',
        data: isoDate(r.data),
        descricao: (r.descricao || '').trim(),
        valor_previsto: Number(r.valorPrevisto || 0),
        valor_realizado: Number(r.valorRealizado || 0)
      };
    })
    .filter((r) => r.ano >= ANO_MIN && r.ano <= ANO_MAX && (r.valor_realizado > 0 || r.valor_previsto > 0))
    .sort((a, b) => (a.ym || '').localeCompare(b.ym || ''));

  const duodecimoTotal = repasses.reduce((acc, r) => acc + r.valor_realizado, 0);
  const duodecimoPorAno = {};
  for (const r of repasses) {
    duodecimoPorAno[String(r.ano)] = (duodecimoPorAno[String(r.ano)] || 0) + r.valor_realizado;
  }

  // 2. Contratos e Aditivos — 2025 até ANO_MAX (sem declarações negativas)
  const contratos = contratosRaw
    .map((c) => {
      const ano = extractYear(c, 'dataVigenciaIN');
      return {
        id: c._id,
        ano,
        numero: (c.numero || c.ordemSequencialTXT || 'S/N').trim(),
        tipo: (c.tipoContrato || 'Contrato').trim(),
        objeto: (c.objeto || '').trim(),
        valor: Number(c.valor || 0),
        inicio: isoDate(c.dataVigenciaIN),
        fim: isoDate(c.dataVigenciaFIM),
        fiscal: (c.fiscalContrato || '').trim() || null,
        pdf_url: toHttpsDoc(c.documento)
      };
    })
    .filter((c) => c.ano >= ANO_MIN && c.ano <= ANO_MAX && !isDeclaracaoNegativa(c.tipo) && !isDeclaracaoNegativa(c.objeto))
    .sort((a, b) => (b.inicio || '').localeCompare(a.inicio || '') || b.valor - a.valor);

  const contratosTotalValor = contratos.reduce((acc, c) => acc + c.valor, 0);
  const contratosPorAno = {};
  for (const c of contratos) {
    const k = String(c.ano);
    if (!contratosPorAno[k]) contratosPorAno[k] = { qtd: 0, valor: 0 };
    contratosPorAno[k].qtd++;
    contratosPorAno[k].valor += c.valor;
  }

  // 3. Licitações e Dispensas — 2025 até ANO_MAX (sem declarações negativas)
  const licitacoes = licitacoesRaw
    .map((l) => {
      const ano = extractYear(l, 'dataPubli');
      return {
        id: l._id,
        ano,
        numero: (l.numero || l.ordemSequencialText || 'S/N').trim(),
        modalidade: (l.modalidade || 'Licitação').trim(),
        objeto: (l.objeto || '').trim(),
        valor_estimado: Number(l.valorEstimado || 0),
        data: isoDate(l.dataPubli) || isoDate(l.dataAbertura),
        situacao: (l.situacao || '').trim() || null
      };
    })
    .filter((l) => l.ano >= ANO_MIN && l.ano <= ANO_MAX && !isDeclaracaoNegativa(l.modalidade) && !isDeclaracaoNegativa(l.objeto))
    .sort((a, b) => (b.data || '').localeCompare(a.data || ''));

  const licitacoesPorModalidade = new Map();
  for (const l of licitacoes) {
    const m = l.modalidade;
    if (!licitacoesPorModalidade.has(m)) licitacoesPorModalidade.set(m, { modalidade: m, qtd: 0, valor: 0 });
    const entry = licitacoesPorModalidade.get(m);
    entry.qtd++;
    entry.valor += l.valor_estimado;
  }

  // 4. Diárias de Viagem — 2025 até ANO_MAX
  const diarias = diariasRaw
    .map((d) => {
      const ano = extractYear(d, 'dataPortaria');
      const cargoRaw = (d.cargo || '').trim();
      const ehVereador = /vereador/i.test(cargoRaw);
      return {
        id: d._id,
        ano,
        portaria: (d.numeroPortaria || 'S/N').trim(),
        data: isoDate(d.dataPortaria) || isoDate(d.inicioViagem),
        inicio: isoDate(d.inicioViagem),
        fim: isoDate(d.fimViagem),
        nome: normNomePessoa(d.nome),
        cargo: cargoRaw || 'Não informado',
        eh_vereador: ehVereador,
        destino: normDestino(d.destino),
        motivo: (d.motivo || '').replace(/\s+/g, ' ').trim(),
        qtd_diarias: Number(d.quantidadeDiarias || 0),
        valor: Number(d.valorTotal || 0)
      };
    })
    .filter((d) => d.ano >= ANO_MIN && d.ano <= ANO_MAX && d.valor > 0 && !isDeclaracaoNegativa(d.nome))
    .sort((a, b) => (b.data || '').localeCompare(a.data || ''));

  const diariasTotalValor = diarias.reduce((acc, d) => acc + d.valor, 0);
  const diariasPorPessoa = new Map();
  const diariasPorDestino = new Map();
  for (const d of diarias) {
    if (!diariasPorPessoa.has(d.nome)) {
      diariasPorPessoa.set(d.nome, { nome: d.nome, cargo: d.cargo, eh_vereador: d.eh_vereador, viagens: 0, valor: 0, destinos: new Set() });
    }
    const p = diariasPorPessoa.get(d.nome);
    p.viagens++;
    p.valor += d.valor;
    p.destinos.add(d.destino);

    if (!diariasPorDestino.has(d.destino)) {
      diariasPorDestino.set(d.destino, { destino: d.destino, viagens: 0, valor: 0 });
    }
    const dst = diariasPorDestino.get(d.destino);
    dst.viagens++;
    dst.valor += d.valor;
  }

  const rankingDiarias = [...diariasPorPessoa.values()]
    .map((x) => ({ ...x, destinos: [...x.destinos] }))
    .sort((a, b) => b.valor - a.valor);
  const rankingDestinos = [...diariasPorDestino.values()].sort((a, b) => b.valor - a.valor);

  // 5. Dados institucionais da API do SAPL (Mesa Diretora atual, Comissões e Audiências Públicas)
  console.log('==> Coletando Mesa Diretora, Comissões e Audiências Públicas no SAPL...');
  const [mesasRes, comissoesRes, reunioesRes, audienciasRes] = await Promise.all([
    fetchJson(`${SAPL_API}/parlamentares/mesadiretora/?page_size=20&o=-id`),
    fetchJson(`${SAPL_API}/comissoes/comissao/?page_size=50`),
    fetchJson(`${SAPL_API}/comissoes/reuniao/?page_size=1`),
    fetchJson(`${SAPL_API}/audiencia/audienciapublica/?page_size=10&o=-data`)
  ]);

  const mesaAtualObj =
    (mesasRes.results || []).find((m) => String(m.__str__ || '').includes('(Atual)') && String(m.__str__ || '').includes(String(ANO_MAX))) ||
    (mesasRes.results || []).find((m) => String(m.__str__ || '').includes('(Atual)')) ||
    (mesasRes.results || [])[0];

  let mesaMembros = [];
  if (mesaAtualObj) {
    const compRes = await fetchJson(`${SAPL_API}/parlamentares/composicaomesa/?mesa_diretora=${mesaAtualObj.id}&page_size=20`);
    mesaMembros = (compRes.results || []).map((c) => {
      const [nome, cargo] = String(c.__str__ || '').split(' - ');
      return {
        parlamentar_id: c.parlamentar,
        nome: (nome || '').trim(),
        cargo: (cargo || '').trim()
      };
    });
  }

  const comissoesAtivas = (comissoesRes.results || [])
    .filter((c) => c.ativa !== false)
    .map((c) => ({ id: c.id, sigla: c.sigla, nome: c.nome }));

  const now = new Date();
  const atualizadoBr = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    dateStyle: 'short',
    timeStyle: 'short'
  }).format(now);

  const gestao = {
    atualizado_em_iso: now.toISOString(),
    atualizado_em_br: atualizadoBr,
    periodo: `${ANO_MIN}–${ANO_MAX}`,
    fontes: {
      portal_cr2: 'https://www.portalcr2.com.br/entidade/cm-santarem',
      repasses: 'https://www.portalcr2.com.br/repasses/repasses-cm-santarem',
      contratos: 'https://www.portalcr2.com.br/contratos/contratos-cm-santarem',
      licitacoes: 'https://www.portalcr2.com.br/licitacoes/licitacoes-cm-santarem',
      diarias: 'https://www.portalcr2.com.br/diarias/diarias-cm-santarem',
      mesa_sapl: 'https://sapl.santarem.pa.leg.br/mesa-diretora/',
      comissoes_sapl: 'https://sapl.santarem.pa.leg.br/comissao/'
    },
    resumo: {
      duodecimo_total: Number(duodecimoTotal.toFixed(2)),
      duodecimo_meses: repasses.length,
      duodecimo_por_ano: duodecimoPorAno,
      contratos_total_qtd: contratos.length,
      contratos_total_valor: Number(contratosTotalValor.toFixed(2)),
      contratos_por_ano: contratosPorAno,
      licitacoes_total_qtd: licitacoes.length,
      licitacoes_total_valor: Number(licitacoes.reduce((a, l) => a + l.valor_estimado, 0).toFixed(2)),
      diarias_total_qtd: diarias.length,
      diarias_total_valor: Number(diariasTotalValor.toFixed(2)),
      comissoes_total: comissoesAtivas.length,
      reunioes_comissoes_total: reunioesRes.pagination?.total_entries || 0,
      audiencias_publicas_total: audienciasRes.pagination?.total_entries || 0
    },
    repasses,
    contratos,
    licitacoes,
    licitacoes_por_modalidade: [...licitacoesPorModalidade.values()].sort((a, b) => b.qtd - a.qtd),
    diarias_ranking_pessoas: rankingDiarias,
    diarias_ranking_destinos: rankingDestinos,
    diarias_lista: diarias,
    mesa_diretora: {
      descricao: mesaAtualObj?.__str__ || 'Mesa Diretora Atual',
      membros: mesaMembros
    },
    comissoes: comissoesAtivas,
    declaracoes_zero_gasto: [
      { item: 'Cartão de Crédito Corporativo', url: 'https://www.portalcr2.com.br/gastos-cartao-de-credito/cartao-de-credito-cm-santarem' },
      { item: 'Cotas Parlamentares / Verba Indenizatória', url: 'https://www.portalcr2.com.br/cotas-parlamentares/cotas-parlamentares-cm-santarem' },
      { item: 'Obras Paralisadas', url: 'https://www.portalcr2.com.br/obras-paralisadas/obras-paralisadas-cm-santarem' },
      { item: 'Convênios / Transferências Voluntárias', url: 'https://www.portalcr2.com.br/convenio-tranf-voluntaria/transferencias-voluntarias-cm-santarem' }
    ]
  };

  // Atualiza changelog.json com novidades de Câmara em Dados (contratos, licitações, diárias, duodécimo)
  try {
    const changelogPath = path.join(OUT_DIR, 'changelog.json');
    let prevGestao = null;
    try {
      prevGestao = JSON.parse(await fs.readFile(OUT_FILE, 'utf8'));
    } catch {}
    let changelog = null;
    try {
      changelog = JSON.parse(await fs.readFile(changelogPath, 'utf8'));
    } catch {}

    if (prevGestao && changelog && Array.isArray(changelog.historico) && changelog.historico.length > 0) {
      const latest = changelog.historico[0];
      const diffContratos = Math.max(0, gestao.resumo.contratos_total_qtd - (prevGestao.resumo?.contratos_total_qtd || 0));
      const diffLic = Math.max(0, gestao.resumo.licitacoes_total_qtd - (prevGestao.resumo?.licitacoes_total_qtd || 0));
      const diffDiarias = Math.max(0, gestao.resumo.diarias_total_qtd - (prevGestao.resumo?.diarias_total_qtd || 0));
      const diffDuo = Math.max(0, gestao.resumo.duodecimo_meses - (prevGestao.resumo?.duodecimo_meses || 0));

      latest.deltas = latest.deltas || {};
      latest.deltas.contratos = (latest.deltas.contratos || 0) + diffContratos;
      latest.deltas.licitacoes = (latest.deltas.licitacoes || 0) + diffLic;
      latest.deltas.diarias = (latest.deltas.diarias || 0) + diffDiarias;
      latest.deltas.duodecimo_meses = (latest.deltas.duodecimo_meses || 0) + diffDuo;

      latest.detalhes = latest.detalhes || [];
      if (diffContratos > 0) latest.detalhes.push(`${diffContratos} ${diffContratos === 1 ? 'novo contrato publicado' : 'novos contratos publicados'} em Câmara em Dados`);
      if (diffLic > 0) latest.detalhes.push(`${diffLic} ${diffLic === 1 ? 'nova licitação publicada' : 'novas licitações publicadas'} em Câmara em Dados`);
      if (diffDiarias > 0) latest.detalhes.push(`${diffDiarias} ${diffDiarias === 1 ? 'nova diária de viagem registrada' : 'novas diárias de viagem registradas'} no Portal da Transparência`);
      if (diffDuo > 0) latest.detalhes.push(`${diffDuo} ${diffDuo === 1 ? 'novo repasse mensal do duodécimo' : 'novos repasses mensais do duodécimo'} registrado`);

      latest.total_novidades = (latest.total_novidades || 0) + diffContratos + diffLic + diffDiarias + diffDuo;
      await fs.writeFile(changelogPath, JSON.stringify(changelog, null, 2), 'utf8');
    }
  } catch (err) {
    console.warn('Aviso ao complementar changelog.json:', err.message);
  }

  await fs.writeFile(OUT_FILE, JSON.stringify(gestao, null, 2), 'utf8');
  console.log(`\n==> gestao.json salvo com sucesso!`);
  console.log(`- Duodécimo (${repasses.length} meses): R$ ${duodecimoTotal.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`);
  console.log(`- Contratos e aditivos: ${contratos.length} (R$ ${contratosTotalValor.toLocaleString('pt-BR', { minimumFractionDigits: 2 })})`);
  console.log(`- Licitações e dispensas: ${licitacoes.length}`);
  console.log(`- Diárias de viagem: ${diarias.length} (R$ ${diariasTotalValor.toLocaleString('pt-BR', { minimumFractionDigits: 2 })})`);
  console.log(`- Mesa Diretora: ${mesaMembros.length} membros | Comissões: ${comissoesAtivas.length}`);
}

main().catch((err) => {
  console.error('ERRO NA COLETA DE GESTÃO:', err);
  process.exit(1);
});
