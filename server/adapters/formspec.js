/**
 * ADAPTADOR 4 — FormDefinition__c, definição 100% custom.
 *
 * As três fontes anteriores leem uma estrutura que o Salesforce mantém para
 * OUTRO propósito — Page Layout existe para a tela interna, Screen Flow para
 * ser executado — e por isso cada uma esbarra num limite diferente: o layout
 * não modela condição nem anexo, o flow não declara Record Type nem aceita
 * obrigatoriedade por formulário.
 *
 * Aqui a estrutura existe para ser formulário. Uma tabela só, com Record Type
 * dizendo o que cada linha é:
 *
 *   Form        a raiz — objeto e Record Type de destino, canal, Tipo do registro
 *   Section     agrupamento, com visibilidade própria
 *   Field       campo, vinculado a um campo do SObject
 *   Reference   campo em que o usuário escolhe UM registro (vai como texto)
 *   MultiReference  o usuário escolhe VÁRIOS registros; cada um vira um
 *               registro de ChildObjectApiName__c (ex.: CaseContract__c)
 *               ligado ao Caso gerado, nada no registro do formulário
 *   Attachment  documento exigido, tratado como componente
 *   Rule        regra de visibilidade, filha do componente que afeta
 *   Content     bloco de texto estático
 *
 * Chamadas — duas:
 *   POST /composite                                    schema dos campos,
 *                                                      dependências de picklist,
 *                                                      a especificação inteira
 *                                                      e o Record Type de destino
 *   GET  /ui-api/object-info/{obj}/picklist-values/{rt} valores válidos
 *
 * As picklists ficam de fora por imposição do Salesforce: o composite recusa
 * recursos de ui-api com INVALID_BATCH_REQUEST, e é a única fonte que respeita
 * Record Type e devolve as dependências.
 *
 * O que NÃO se guarda aqui, de propósito: label, tipo, tamanho e ajuda do
 * campo. Isso é metadado do campo e vem do schema em tempo de leitura.
 * Duplicar aqui criaria uma segunda verdade que diverge no dia em que alguém
 * mexer no campo.
 */

import { soql, getPicklistValues, getObjectInfo, schemaEFormulario, schemaDasListas } from '../salesforce.js';
import {
  emptyContract,
  makeField,
  applyEntityParticle,
  indexarCampos,
  applyPicklistValues,
  normalizeOperator,
  backendFieldsFromForm,
} from '../contract.js';
import { config } from '../config.js';

const OBJ = config.formsObject || 'FormDefinition__c';

/**
 * Para onde vão as escolhas de uma referência múltipla quando a linha NÃO diz.
 *
 * Hoje cada componente MultiReference carrega o próprio destino, copiado da
 * entrada da categoria `MultiReference` do FormBuilderAllowlist__mdt quando o
 * Form Builder salva (ver `vinculoDe`). Linhas salvas antes disso não têm
 * essas colunas — e eram sempre os contratos do Caso: `CaseContract__c`, com o
 * id externo em `RelatedContractExternalId__c`, que o trigger resolve no
 * lookup `RelatedContract__c`. Mesmo fallback do formRunner (`linkOf`).
 */
const VINCULO_LEGADO = Object.freeze({
  object: 'CaseContract__c',
  caseField: 'Case__c',
  externalIdField: 'RelatedContractExternalId__c',
});

/** O lookup do Caso que aponta para o envio — o mesmo caminho do SLA. */
const CAMPO_DO_ENVIO = config.slaSubmissionField;

/**
 * O destino de UMA referência múltipla, lido da própria linha:
 *
 *   ChildObjectApiName__c     objeto criado por escolha      (CaseContract__c)
 *   ChildCaseFieldApiName__c  lookup que recebe o Id do Caso (Case__c)
 *   FieldApiName__c           campo que recebe o id externo  (RelatedContractExternalId__c)
 *
 * Componentes diferentes podem apontar para objetos e campos diferentes. Coluna
 * vazia cai no destino legado, coluna a coluna, como no formRunner.
 */
function vinculoDe(r) {
  return {
    object: r.ChildObjectApiName__c || VINCULO_LEGADO.object,
    caseField: r.ChildCaseFieldApiName__c || VINCULO_LEGADO.caseField,
    externalIdField: r.FieldApiName__c || VINCULO_LEGADO.externalIdField,
    submissionField: CAMPO_DO_ENVIO,
  };
}

const CAMPOS = `Id, Name, RecordType.DeveloperName, Form__c, Parent__c, Sort__c, Width__c,
  Columns__c, Column__c, FullRow__c,
  ObjectApiName__c, TargetRecordTypeDevName__c,
  FormKey__c, Version__c, Status__c, VersionKey__c,
  TypeFieldApiName__c, TypeValue__c, PriorityFieldApiName__c, PriorityValue__c,
  VersionFieldApiName__c, QueueDeveloperName__c,
  Channel__c, PublicLabel__c, Description__c,
  FieldApiName__c, LabelOverride__c, HelpTextOverride__c, Placeholder__c, DefaultValue__c, IsHidden__c,
  IsRequired__c, IsReadOnly__c, Choices__c,
  DocumentCode__c, AcceptedTypes__c, MinFiles__c, MaxFiles__c, MaxSizeMb__c,
  ConditionFieldApiName__c, ConditionObjectApiName__c, Operator__c, Value__c, Effect__c,
  FilterLogicType__c, FilterLogic__c,
  Body__c, ItemLabel__c, AddButtonText__c,
  Message__c, RequiredLogicType__c, ValidationLogicType__c, ValueSource__c,
  ChildObjectApiName__c, ChildRelationshipField__c, MinItems__c, MaxItems__c,
  ChildRecordTypeDevName__c, ChildCaseFieldApiName__c, ChildListFieldApiName__c,
  MappingType__c, TargetFieldApiName__c,
  ReferenceType__c, ReferenceObjectApiName__c, ExternalIdFieldApiName__c`.replace(/\s+/g, ' ');

/**
 * Onde o canal grava o contexto que manda em todo envio, fora do layout: o
 * e-mail do analista e a SK session (Magic Link). Só na raiz, e só o NOME do
 * campo — o Form Builder copia do FormBuilderAllowlist__mdt ao salvar.
 *
 * Ficam fora de CAMPOS porque nasceram depois (SWSS-5528): numa org sem o
 * deploy, citá-las derrubaria a SOQL inteira e nenhum formulário abriria. A
 * especificação pede com elas e, se a org não as conhece, refaz sem (ver
 * buildContract).
 */
const CAMPOS_DO_CANAL = ['AnalystEmailFieldApiName__c', 'SkSessionFieldApiName__c'];

/** Choices__c é salvo como "a;b;c"; o Salesforce já normaliza (trim, sem repetidos). */
const splitChoices = (raw) =>
  String(raw ?? '')
    .split(';')
    .map((v) => v.trim())
    .filter(Boolean);

/** O Record Type implícito, para pedir picklists de um objeto sem Record Type na lista. */
const MASTER_RECORD_TYPE_ID = '012000000000000AAA';

/**
 * Catálogo: só as linhas raiz. Uma query.
 *
 * Além das versões ativas, traz os RASCUNHOS: esta tela é onde se testa um
 * formulário antes de ativá-lo. Um canal de verdade lista só `IsActive__c = true`
 * — o seletor marca o status de cada versão para não confundir.
 */
export const queryCatalogo = () =>
  `SELECT Id, Name, PublicLabel__c, Description__c, ObjectApiName__c, TargetRecordTypeDevName__c, ` +
  `FormKey__c, Version__c, Status__c, VersionKey__c, ` +
  `TypeFieldApiName__c, TypeValue__c, PriorityFieldApiName__c, PriorityValue__c, ` +
  `VersionFieldApiName__c, Channel__c ` +
  `FROM ${OBJ} WHERE RecordType.DeveloperName = 'Form' AND (IsActive__c = true OR Status__c = 'DRAFT') ` +
  `ORDER BY Name, Version__c`;

/**
 * A especificação inteira.
 *
 * `Id = x OR Form__c = x` é o que dispensa composite e Apex REST: como TODA
 * linha aponta para a raiz, uma condição plana traz a árvore completa. Uma
 * hierarquia em objetos separados precisaria de várias chamadas, porque SOQL
 * só desce um nível de sub-query.
 */
/** Multi-select picklist vem como 'A;B;C'. */
const canais = (valor) => (valor ? String(valor).split(';').filter(Boolean) : []);

// A raiz entra mesmo inativa: um rascunho tem a raiz com IsActive__c = false, e
// sem ela a especificação não monta. Nas outras linhas o filtro continua: linha
// desativada some da leitura.
export const querySpec = (formId, { semCamposDoCanal = false } = {}) =>
  `SELECT ${semCamposDoCanal ? CAMPOS : `${CAMPOS}, ${CAMPOS_DO_CANAL.join(', ')}`} FROM ${OBJ} ` +
  `WHERE (Id = '${formId}' OR Form__c = '${formId}') AND (IsActive__c = true OR Id = '${formId}') ` +
  `ORDER BY Sort__c NULLS FIRST, Name`;

/**
 * O catálogo — as linhas raiz. Uma SOQL, antes de haver formulário escolhido.
 *
 * Devolve também a descrição da chamada. Ela É uma ida ao Salesforce, e ficava
 * fora do inspetor porque acontece em outra rota: a tela mostrava duas chamadas
 * onde houve três, e quem lesse concluiria que o catálogo sai de graça.
 */
export async function listarFormularios() {
  const q = queryCatalogo();
  const r = await soql(q);
  return {
    chamada: {
      label: 'Catálogo de formulários',
      path: `/query?q=${q}`,
      method: 'GET',
      quando: 'ao abrir, antes de escolher',
    },
    forms: (r.records || []).map((f) => ({
      id: f.Id,
      key: f.FormKey__c ?? null,
      version: f.Version__c ?? null,
      status: f.Status__c ?? null,
      versionKey: f.VersionKey__c ?? null,
      label: f.PublicLabel__c || f.Name,
      description: f.Description__c ?? null,
      objectApiName: f.ObjectApiName__c,
      recordTypeDevName: f.TargetRecordTypeDevName__c,
      typeFieldApiName: f.TypeFieldApiName__c ?? null,
      typeValue: f.TypeValue__c ?? null,
      priorityFieldApiName: f.PriorityFieldApiName__c ?? null,
      priorityValue: f.PriorityValue__c ?? null,
      versionFieldApiName: f.VersionFieldApiName__c ?? null,
      channel: f.Channel__c ?? null,
    })),
  };
}

export async function buildContract({ formId, objectApiName, recordTypeDevName = null }) {
  const calls = [];
  const avisos = [];
  const track = (label, path, extra = {}) => calls.push({ label, path, ...extra });

  // 1. Schema, dependências de picklist, especificação e Record Type — numa
  //    viagem só.
  //
  //    O Record Type cabe aqui porque o DeveloperName vem do CATÁLOGO, que o
  //    cliente já leu para montar o seletor. Sem ele, a consulta dependeria do
  //    retorno da especificação, e as subrequisições do lote são independentes
  //    — era isso que obrigava a duas chamadas separadas.
  let q = querySpec(formId);
  let pacote = await schemaEFormulario(objectApiName, {
    specSoql: q,
    recordTypeDevName,
  });

  track(
    'Metadado dos campos + especificação do formulário',
    `/composite → EntityParticle + FieldDefinition (${objectApiName}) + ${OBJ}` +
      (recordTypeDevName ? ' + RecordType' : ''),
    { replayId: `pacote:${objectApiName}:${formId}:${recordTypeDevName ?? ''}`, method: 'POST' }
  );

  // 1.1 Org sem os campos do canal (deploy da SWSS-5528 pendente): a SOQL da
  //     especificação volta INVALID_FIELD e o resto do lote vem certo. Refaz só
  //     ela, sem esses campos — o formulário abre, e o contexto do canal fica
  //     sem destino até o deploy.
  if (CAMPOS_DO_CANAL.some((c) => pacote.erroDaSpec?.includes(c))) {
    avisos.push(
      `${OBJ} desta org ainda não tem ${CAMPOS_DO_CANAL.join(' / ')} (deploy da SWSS-5528 pendente). ` +
        'O formulário abre, mas o e-mail do analista e a SK session não têm campo de destino no envio.'
    );
    q = querySpec(formId, { semCamposDoCanal: true });
    track('Refazendo a especificação sem os campos do canal', `/query?q=${q}`);
    pacote = { ...pacote, spec: (await soql(q)).records ?? [], erroDaSpec: null };
  }

  let indiceDeCampos = indexarCampos(pacote.campos);
  let controladorDe = pacote.controladorDe ?? {};
  let linhas = pacote.spec;

  const raiz = linhas.find((r) => r.Id === formId);
  if (!raiz) throw new Error(`Formulário ${formId} não encontrado em ${OBJ}.`);

  const objeto = raiz.ObjectApiName__c || objectApiName;
  const esperado = raiz.TargetRecordTypeDevName__c;

  if (raiz.ObjectApiName__c && objectApiName && raiz.ObjectApiName__c !== objectApiName) {
    avisos.push(
      `ObjectApiName__c da especificação ("${raiz.ObjectApiName__c}") diverge do palpite usado para o schema ("${objectApiName}"); refazendo o schema com o objeto correto. Catálogo desatualizado no cliente?`
    );

    // O schema já buscado descreveu o objeto ERRADO: campos como picklist
    // não são encontrados no EntityParticle daquele objeto e ficam com o
    // tipo default (String), virando texto simples na UI sem erro nenhum.
    // A especificação é sempre quem manda no objeto de destino, então vale a
    // viagem extra — só acontece quando o palpite do cliente já veio errado.
    track(
      'Refazendo metadado dos campos — objeto divergia do palpite',
      `/composite → EntityParticle + FieldDefinition (${objeto}) + ${OBJ}` +
        (recordTypeDevName ? ' + RecordType' : ''),
      { replayId: `pacote:${objeto}:${formId}:${recordTypeDevName ?? ''}`, method: 'POST' }
    );

    pacote = await schemaEFormulario(objeto, { specSoql: q, recordTypeDevName });
    indiceDeCampos = indexarCampos(pacote.campos);
    controladorDe = pacote.controladorDe ?? {};
    linhas = pacote.spec;
  }

  if (pacote.palpiteRecusado) {
    avisos.push('recordTypeDevName recebido em formato inválido; ignorado e resolvido pela especificação.');
  }

  // Uma subrequisição pode voltar CORTADA — `done: false`, com parte dos
  // registros — e ainda assim com status 200. Nesse caso ela é refeita sozinha,
  // e a viagem extra aparece aqui: senão o inspetor mostraria duas chamadas
  // onde houve três.
  for (const nome of pacote.refeitos ?? []) {
    track(`Refazendo "${nome}" — veio cortado do lote`, '/query (fora do composite)');
    avisos.push(
      `A subrequisição "${nome}" voltou cortada do lote e foi refeita sozinha. ` +
        'Custou uma viagem extra; vale olhar a largura das linhas dessa consulta.'
    );
  }

  // 2. O DeveloperName que chegou é PALPITE. Quem manda é a especificação: se
  //    divergirem, o que veio na requisição é descartado.
  //
  //    Não é zelo teórico. O `RecordTypeId` é campo de back-end, injetado pelo
  //    servidor justamente para o formulário não escolher em que Record Type o
  //    Caso nasce — aceitar o da query string devolveria essa escolha a quem
  //    edita a URL. A divergência também acontece sem má-fé, quando o admin
  //    troca o Record Type e o cliente está com catálogo velho em cache; nos
  //    dois casos, refazer a consulta é o lado certo para errar.
  let rt = pacote.recordType;
  if (rt && rt.DeveloperName !== esperado) {
    avisos.push(
      `recordTypeDevName "${rt.DeveloperName}" diverge da especificação ("${esperado}"); ` +
        'o da especificação prevaleceu. Catálogo desatualizado no cliente?'
    );
    rt = null;
  }

  if (!rt) {
    const qRt =
      `SELECT Id, Name, DeveloperName FROM RecordType WHERE SobjectType = '${objeto}' ` +
      `AND DeveloperName = '${esperado}' LIMIT 1`;
    track('Record Type de destino', `/query?q=${qRt}`);
    rt = (await soql(qRt)).records?.[0] ?? null;
  }

  // 2.1 Objeto sem Record Type correspondente ao TargetRecordTypeDevName__c.
  //     Duas situações bem diferentes escondidas atrás do mesmo "não achei":
  //
  //     a) O objeto não tem Record Types customizados (só o Master implícito)
  //        — caso de CaseSI__c. Aqui TargetRecordTypeDevName__c é só uma
  //        etiqueta informativa, nunca existiu como Record Type de verdade, e
  //        não existindo OUTROS Record Types não existe "picklist errada" a
  //        evitar: cai pro Record Type padrão (`defaultRecordTypeId`, sempre
  //        resolvível) em vez de desistir de toda picklist do formulário.
  //
  //     b) O objeto TEM Record Types de verdade (ex.: Case) e nenhum bate com
  //        o esperado — isso é config errada, não ausência de RT por design.
  //        Aqui NÃO cai pro padrão: usar outro Record Type devolveria valores
  //        de picklist válidos para um contexto diferente do formulário, o
  //        que é pior que não resolver nenhuma. Fica como estava — sem
  //        picklists, com o aviso de erro.
  let rtEhFallback = false;
  if (!rt) {
    track('Record Type padrão (fallback)', `/ui-api/object-info/${objeto}`);
    const info = await getObjectInfo(objeto).catch(() => null);
    const rtsDoObjeto = Object.values(info?.recordTypeInfos ?? {});
    const semRecordTypesCustomizados = rtsDoObjeto.length <= 1;

    if (semRecordTypesCustomizados && info?.defaultRecordTypeId) {
      rt = { Id: info.defaultRecordTypeId, Name: 'Master', DeveloperName: 'Master' };
      rtEhFallback = true;
    }
  }

  // 3. Picklists — continuam na UI API. É a única fonte que respeita Record
  //    Type e devolve as dependências, e não entra em composite: o endpoint
  //    recusa recursos de ui-api com INVALID_BATCH_REQUEST.
  let picklists = null;
  if (rt) {
    track('Valores de picklist', `/ui-api/object-info/${objeto}/picklist-values/${rt.Id}`);
    picklists = await getPicklistValues(objeto, rt.Id);
  }

  // 4. As listas repetíveis. Os campos delas são do objeto dos ITENS, então o
  //    schema e as picklists vêm de lá, pelo Record Type que a lista declara.
  //    Uma viagem para o schema e os Record Types de todos os objetos de lista,
  //    mais uma ida à UI API por par (objeto, Record Type).
  const listas = await contextoDasListas(linhas, { track, avisos });

  const contract = specToContract(linhas, {
    formId,
    objectApiName: objeto,
    indiceDeCampos,
    controladorDe,
    picklists,
    rt,
    rtEhFallback,
    listas,
  });
  contract.diagnostics.calls = calls;
  contract.diagnostics.warnings.unshift(...avisos);
  return contract;
}

/**
 * Schema, Record Types e picklists dos objetos das listas repetíveis.
 *
 * Devolve `{ [objeto]: { indiceDeCampos, controladorDe, recordTypes, picklists } }`,
 * com `recordTypes` e `picklists` por DeveloperName. Sem lista no formulário,
 * não faz viagem nenhuma.
 */
async function contextoDasListas(linhas, { track, avisos }) {
  const listas = linhas.filter(
    (r) => r.RecordType?.DeveloperName === 'RepeatingSection' && r.ChildObjectApiName__c
  );
  if (listas.length === 0) return {};

  const objetos = [...new Set(listas.map((l) => l.ChildObjectApiName__c))];
  track(
    'Metadado dos campos das listas + Record Types dos itens',
    `/composite → EntityParticle + FieldDefinition (${objetos.join(', ')}) + RecordType`,
    { replayId: `listas:${objetos.join(',')}`, method: 'POST' }
  );
  const lote = await schemaDasListas(objetos);
  for (const nome of lote?.refeitos ?? []) {
    track(`Refazendo "${nome}" — veio cortado do lote`, '/query (fora do composite)');
  }

  const contexto = {};
  for (const o of objetos) {
    const doObjeto = lote?.porObjeto?.[o] ?? { campos: [], controladorDe: {} };
    const recordTypes = {};
    for (const r of lote?.recordTypes ?? []) if (r.SobjectType === o) recordTypes[r.DeveloperName] = r;
    contexto[o] = {
      indiceDeCampos: indexarCampos(doObjeto.campos),
      controladorDe: doObjeto.controladorDe,
      recordTypes,
      picklists: {},
    };
  }

  // Uma ida por par (objeto, Record Type): duas listas no mesmo objeto e Record
  // Type, como "quem sai" e "quem entra", dividem a mesma resposta.
  const pares = new Map();
  for (const l of listas) {
    const o = l.ChildObjectApiName__c;
    const devName = l.ChildRecordTypeDevName__c || null;
    const rtDoItem = devName ? contexto[o].recordTypes[devName] : null;
    if (devName && !rtDoItem) {
      avisos.push(
        `Lista "${l.Name}": o Record Type "${devName}" não existe ou está inativo em ${o}. ` +
          'Os itens vão sem RecordTypeId, e as picklists usam os valores do Record Type padrão.'
      );
    }
    const chave = devName && rtDoItem ? devName : '';
    if (!pares.has(`${o}|${chave}`)) pares.set(`${o}|${chave}`, { o, chave, id: rtDoItem?.Id ?? MASTER_RECORD_TYPE_ID });
  }

  for (const { o, chave, id } of pares.values()) {
    track(
      `Valores de picklist dos itens (${o}${chave ? ` · ${chave}` : ''})`,
      `/ui-api/object-info/${o}/picklist-values/${id}`
    );
    contexto[o].picklists[chave] = await getPicklistValues(o, id).catch(() => null);
  }
  return contexto;
}

/**
 * Tradução pura: linhas de FormDefinition__c -> contrato. Sem I/O, testável offline.
 */
export function specToContract(
  linhas,
  { formId, objectApiName, indiceDeCampos, controladorDe = {}, picklists, rt, rtEhFallback = false, listas = {} }
) {
  const contract = emptyContract('FORM_SPEC', objectApiName);
  const raiz = linhas.find((r) => r.Id === formId);
  const tipo = (r) => r.RecordType?.DeveloperName;

  contract.recordType = rt
    ? { id: rt.Id, developerName: raiz.TargetRecordTypeDevName__c, label: rt.Name }
    : { id: null, developerName: raiz.TargetRecordTypeDevName__c, label: null };

  contract.formDefinition = {
    id: raiz.Id,
    key: raiz.FormKey__c ?? null,
    version: raiz.Version__c ?? null,
    status: raiz.Status__c ?? null,
    versionKey: raiz.VersionKey__c ?? null,
    label: raiz.PublicLabel__c || raiz.Name,
    source: 'FORM_SPEC',
    channel: raiz.Channel__c ?? null,
    description: raiz.Description__c ?? null,
    // Onde o canal grava o contexto do envio (ver CAMPOS_DO_CANAL). Só o nome
    // do campo: o valor vem do canal, não do formulário.
    analystEmailFieldApiName: raiz.AnalystEmailFieldApiName__c ?? null,
    skSessionFieldApiName: raiz.SkSessionFieldApiName__c ?? null,
  };

  contract.backendFields = backendFieldsFromForm({
    recordType: contract.recordType,
    typeFieldApiName: raiz.TypeFieldApiName__c,
    typeValue: raiz.TypeValue__c,
    priorityFieldApiName: raiz.PriorityFieldApiName__c,
    priorityValue: raiz.PriorityValue__c,
    versionFieldApiName: raiz.VersionFieldApiName__c,
    versionKey: raiz.VersionKey__c,
  });

  if (!rt) {
    contract.diagnostics.warnings.push(
      `Record Type "${raiz.TargetRecordTypeDevName__c}" não existe ou está inativo em ${objectApiName}, ` +
        'e o objeto não tem Record Type padrão resolvível. Picklists não puderam ser resolvidas.'
    );
  } else if (rtEhFallback) {
    contract.diagnostics.warnings.push(
      `Record Type "${raiz.TargetRecordTypeDevName__c}" não existe em ${objectApiName} — objeto sem Record ` +
        'Types customizados. Usando o Record Type padrão (Master) para resolver as picklists; ' +
        'comportamento esperado para este objeto, não um erro de configuração.'
    );
  }

  // --- índice das regras, por componente alvo ---
  const regrasPorAlvo = new Map();
  for (const r of linhas.filter((x) => tipo(x) === 'Rule')) {
    if (!r.Parent__c) continue;
    if (!regrasPorAlvo.has(r.Parent__c)) regrasPorAlvo.set(r.Parent__c, []);
    regrasPorAlvo.get(r.Parent__c).push(r);
  }

  /**
   * O MODO da lógica vive no componente alvo, não na regra — igual ao
   * "Show component when" da FlexiPage. As regras são os filtros numerados,
   * e o número é a Ordem (Sort__c) de cada uma.
   */
  const condicoesDe = (regras) =>
    regras.map((r) => ({
      field: r.ConditionFieldApiName__c,
      // Dentro de uma lista, diz se o valor vem do item ou do formulário em
      // volta. Vazio: o escopo do próprio componente.
      object: r.ConditionObjectApiName__c ?? null,
      operator: normalizeOperator(r.Operator__c),
      value: r.Value__c,
      valueSource: r.ValueSource__c || 'LITERAL',
    }));

  const regrasComEfeito = (alvo, efeito) =>
    (regrasPorAlvo.get(alvo.Id) || [])
      // Regra antiga sem efeito gravado é SHOW: era o único que existia.
      .filter((r) => (r.Effect__c || 'SHOW') === efeito)
      .sort((a, b) => (a.Sort__c ?? 0) - (b.Sort__c ?? 0));

  const visibilidadeDe = (alvo) => {
    const regras = regrasComEfeito(alvo, 'SHOW');
    if (regras.length === 0) return null;

    const modo = alvo.FilterLogicType__c || 'ALL';
    if (modo === 'CUSTOM' && !alvo.FilterLogic__c) {
      contract.diagnostics.warnings.push(
        `"${alvo.Name}" usa lógica CUSTOM sem expressão preenchida; tratado como ALL.`
      );
    }

    return {
      logic: modo === 'CUSTOM' && alvo.FilterLogic__c ? 'CUSTOM' : modo === 'ANY' ? 'ANY' : 'ALL',
      expression: modo === 'CUSTOM' ? alvo.FilterLogic__c ?? null : null,
      conditions: condicoesDe(regras),
    };
  };

  /**
   * Obrigatoriedade condicional: mesma máquina de filtros da visibilidade, com
   * grupo e lógica próprios. Um campo pode aparecer sob uma condição e só ser
   * exigido sob outra — por isso não dá para reaproveitar FilterLogicType__c.
   */
  const obrigatoriedadeDe = (alvo) => {
    const regras = regrasComEfeito(alvo, 'REQUIRE');
    if (regras.length === 0) return null;
    return {
      logic: alvo.RequiredLogicType__c === 'ANY' ? 'ANY' : 'ALL',
      expression: null,
      conditions: condicoesDe(regras),
    };
  };

  /**
   * Validação customizada. A condição descreve quando o preenchimento é
   * INVÁLIDO — é a semântica do Cognito, onde a expressão dispara a mensagem.
   * Sem mensagem a regra não teria o que dizer ao usuário, então é descartada
   * com aviso em vez de bloquear o envio em silêncio.
   */
  const validacaoDe = (alvo) => {
    const regras = regrasComEfeito(alvo, 'BLOCK');
    if (regras.length === 0) return null;
    if (!alvo.Message__c) {
      contract.diagnostics.warnings.push(
        `"${alvo.Name}" tem regra de validação sem mensagem; ignorada.`
      );
      return null;
    }
    return {
      message: alvo.Message__c,
      logic: alvo.ValidationLogicType__c === 'ANY' ? 'ANY' : 'ALL',
      expression: null,
      conditions: condicoesDe(regras),
    };
  };

  // --- filhos: quem tem Parent__c vazio é filho direto da raiz ---
  const filhosDe = (paiId) =>
    linhas
      // Regras e de-para não são componentes visuais: ficam fora da árvore. Os
      // valores padrão de lista (FieldMapping LISTPREFILL) são filhos da lista,
      // e o Salesforce os aplica sozinho quando o item chega.
      .filter((r) => r.Id !== formId && tipo(r) !== 'Rule' && tipo(r) !== 'FieldMapping')
      .filter((r) => (paiId === formId ? !r.Parent__c : r.Parent__c === paiId))
      .sort((a, b) => (a.Sort__c ?? 0) - (b.Sort__c ?? 0));

  // --- conversão de um componente em item do contrato ---
  const anexos = [];

  // O schema que um componente usa: o do formulário, ou o do objeto da lista
  // quando ele está dentro de uma (ver `contextoDasListas`).
  const contextoDoFormulario = { indiceDeCampos, controladorDe, picklists };

  const paraItem = (r, ctx = contextoDoFormulario) => {
    const t = tipo(r);

    if (t === 'Content') {
      return {
        kind: 'content',
        apiName: `__content_${r.Id}`,
        label: r.Name,
        html: r.Body__c ?? '',
        width: r.Width__c ?? 'FULL',
        visibility: visibilidadeDe(r),
      };
    }

    if (t === 'Attachment') {
      const item = {
        kind: 'attachment',
        apiName: `__attachment_${r.DocumentCode__c || r.Id}`,
        label: r.Name,
        code: r.DocumentCode__c ?? null,
        required: r.IsRequired__c === true,
        minFiles: r.MinFiles__c ?? (r.IsRequired__c ? 1 : 0),
        maxFiles: r.MaxFiles__c ?? null,
        maxSizeMb: r.MaxSizeMb__c ?? null,
        acceptedTypes: r.AcceptedTypes__c ? r.AcceptedTypes__c.split(',').map((s) => s.trim()) : [],
        width: r.Width__c ?? 'FULL',
        visibility: visibilidadeDe(r),
        requiredWhen: obrigatoriedadeDe(r),
        validation: validacaoDe(r),
      };
      anexos.push(item);
      return item;
    }

    if (t === 'MultiReference') {
      // FieldApiName__c aqui é campo do objeto do VÍNCULO, não do formulário:
      // as escolhas não vão no registro do formulário. O apiName é só a chave
      // da resposta em `values` — o Id da linha, para duas referências
      // múltiplas no mesmo formulário não colidirem.
      if (!r.ChildObjectApiName__c || !r.ChildCaseFieldApiName__c || !r.FieldApiName__c) {
        contract.diagnostics.warnings.push(
          `"${r.LabelOverride__c || r.Name}" é referência múltipla salva sem destino completo ` +
            '(ChildObjectApiName__c / ChildCaseFieldApiName__c / FieldApiName__c); ' +
            `o que falta usa o legado ${VINCULO_LEGADO.object}.${VINCULO_LEGADO.caseField} / ` +
            `${VINCULO_LEGADO.externalIdField}. Salvar de novo no Form Builder grava o destino.`
        );
      }
      return {
        kind: 'multireference',
        apiName: `__multiref_${r.Id}`,
        label: r.LabelOverride__c || r.Name,
        helpText: r.HelpTextOverride__c ?? null,
        placeholder: r.Placeholder__c ?? null,
        required: r.IsRequired__c === true,
        reference: {
          type: r.ReferenceType__c ?? null,
          object: r.ReferenceObjectApiName__c ?? null,
          externalIdField: r.ExternalIdFieldApiName__c ?? null,
        },
        // Para onde vai cada escolha: um registro de `link.object`, com o Id do
        // Caso em `link.caseField` e o id externo em `link.externalIdField`.
        link: vinculoDe(r),
        width: r.Width__c ?? 'FULL',
        visibility: visibilidadeDe(r),
        requiredWhen: obrigatoriedadeDe(r),
        validation: validacaoDe(r),
      };
    }

    if (t === 'Field' || t === 'Reference') {
      let campo = makeField(r.FieldApiName__c, {
        label: r.LabelOverride__c || r.FieldApiName__c,
        required: r.IsRequired__c === true,
        readOnly: r.IsReadOnly__c === true,
        visibility: visibilidadeDe(r),
      });
      campo = applyEntityParticle(campo, ctx.indiceDeCampos, ctx.controladorDe);
      if (ctx.picklists) campo = applyPicklistValues(campo, ctx.picklists);

      // Escolhas cadastradas no Form Builder (Choices__c, "a;b;c") num campo
      // de texto: o canal desenha como lista de opções, e o que vai pro
      // Salesforce continua sendo o texto escolhido.
      const escolhas = t === 'Field' ? splitChoices(r.Choices__c) : [];
      if (escolhas.length) {
        campo.options = escolhas.map((v) => ({ value: v, label: v, validFor: [] }));
        campo.controllerField = null;
        campo.controllerValues = null;
        campo.dataType = 'Picklist';
      }

      // O que a especificação diz vence o schema, porque é escolha de
      // formulário; o resto continua vindo do object-info.
      if (r.LabelOverride__c) campo.label = r.LabelOverride__c;
      if (r.HelpTextOverride__c) campo.helpText = r.HelpTextOverride__c;
      campo.required = r.IsRequired__c === true;
      campo.kind = t === 'Reference' ? 'reference' : 'field';
      if (t === 'Reference') {
        // O que o usuário escolhe neste campo. O front abre o seletor da
        // entidade e grava o identificador externo como TEXTO em
        // FieldApiName__c — o Salesforce resolve o lookup depois, sem travar
        // a criação quando não há correspondência.
        campo.reference = {
          type: r.ReferenceType__c ?? null,
          object: r.ReferenceObjectApiName__c ?? null,
          externalIdField: r.ExternalIdFieldApiName__c ?? null,
        };
      }
      campo.width = r.Width__c ?? 'FULL';
      campo.placeholder = r.Placeholder__c ?? null;
      campo.defaultValue = r.DefaultValue__c ?? null;
      campo.hidden = r.IsHidden__c === true;
      campo.requiredWhen = obrigatoriedadeDe(r);
      campo.validation = validacaoDe(r);
      return campo;
    }

    return null;
  };

  // O lugar do componente nas colunas da seção (Column__c, FullRow__c). Vale
  // para qualquer tipo; o `width` acima só é lido numa seção sem colunas.
  const paraItemNaColuna = (r, ctx) => {
    const item = paraItem(r, ctx);
    if (item) {
      item.column = r.Column__c ?? null;
      item.fullRow = r.FullRow__c === true;
    }
    return item;
  };

  // --- monta as seções ---
  const secoes = [];
  const soltos = [];

  for (const filho of filhosDe(formId)) {
    const t = tipo(filho);

    if (t === 'RepeatingSection') {
      // Uma lista não é uma seção com adorno: os campos dentro dela endereçam
      // OUTRO objeto, e no envio ela vira um array de registros filhos em vez
      // de campos no Caso.
      if (!filho.ChildObjectApiName__c) {
        contract.diagnostics.warnings.push(
          `Lista "${filho.Name}" está sem objeto de destino; ignorada.`
        );
        continue;
      }
      // O item se liga ao Caso (`ChildCaseFieldApiName__c`, o modelo atual) ou,
      // no modelo antigo, direto ao registro (`ChildRelationshipField__c`).
      // Sem nenhum dos dois não há como ligar o item a nada.
      if (!filho.ChildCaseFieldApiName__c && !filho.ChildRelationshipField__c) {
        contract.diagnostics.warnings.push(
          `Lista "${filho.Name}" está sem campo de vínculo (nem do Caso, nem do registro); ignorada.`
        );
        continue;
      }

      const ctxDaLista = listas[filho.ChildObjectApiName__c];
      const devName = filho.ChildRecordTypeDevName__c || null;
      const rtDoItem = devName ? ctxDaLista?.recordTypes?.[devName] ?? null : null;
      const contextoDosItens = ctxDaLista
        ? {
            indiceDeCampos: ctxDaLista.indiceDeCampos,
            controladorDe: ctxDaLista.controladorDe,
            picklists: ctxDaLista.picklists?.[rtDoItem ? devName : ''] ?? null,
          }
        : // Sem o contexto da lista (tradução offline sem o schema do item), os
          // campos saem só com o que a especificação declara.
          { indiceDeCampos: {}, controladorDe: {}, picklists: null };

      const itensDaLista = filhosDe(filho.Id)
        .filter((r) => {
          if (tipo(r) !== 'MultiReference') return true;
          contract.diagnostics.warnings.push(
            `"${r.Name}" é referência múltipla dentro da lista "${filho.Name}", o que não é suportado; ignorada.`
          );
          return false;
        })
        .map((r) => paraItemNaColuna(r, contextoDosItens))
        .filter(Boolean);

      secoes.push({
        id: filho.Id,
        label: filho.Name,
        visibility: visibilidadeDe(filho),
        columns: filho.Columns__c ?? null,
        repeating: true,
        itemLabel: filho.ItemLabel__c || 'Item',
        addButtonText: filho.AddButtonText__c || 'Adicionar item',
        minItems: filho.MinItems__c ?? null,
        maxItems: filho.MaxItems__c ?? null,
        childObject: filho.ChildObjectApiName__c,
        childRecordTypeDevName: devName,
        childRecordTypeId: rtDoItem?.Id ?? null,
        caseField: filho.ChildCaseFieldApiName__c ?? null,
        listField: filho.ChildListFieldApiName__c ?? null,
        childRelationshipField: filho.ChildRelationshipField__c ?? null,
        submissionField: CAMPO_DO_ENVIO,
        // Valores que o Salesforce aplica sozinho em cada item que chega com o
        // Id da lista — só para exibição; nada disso vai no envio.
        listDefaults: linhas
          .filter((r) => tipo(r) === 'FieldMapping' && r.MappingType__c === 'LISTPREFILL' && r.Parent__c === filho.Id)
          .map((r) => ({ field: r.TargetFieldApiName__c, value: r.DefaultValue__c })),
        fields: itensDaLista,
      });
      continue;
    }

    if (t === 'Section') {
      // Lambda, e não `map(paraItem)`: o índice do map cairia no lugar do contexto.
      const itens = filhosDe(filho.Id).map((r) => paraItemNaColuna(r)).filter(Boolean);
      secoes.push({
        id: filho.Id,
        label: filho.Name,
        visibility: visibilidadeDe(filho),
        // null: definição de antes das colunas, desenhada pelo `width` (legado).
        columns: filho.Columns__c ?? null,
        repeating: false,
        fields: itens,
      });
    } else {
      const item = paraItem(filho);
      if (item) soltos.push(item);
    }
  }

  // Componentes na raiz, fora de qualquer seção, viram uma seção sem título.
  if (soltos.length) secoes.unshift({ id: 'raiz', label: null, visibility: null, fields: soltos });

  contract.sections = secoes.filter((s) => s.fields.length > 0);

  // Agregado de anexos, para o mesmo validador das outras fontes continuar
  // servindo. Os itens seguem posicionados dentro das seções.
  const obrigatorios = anexos.filter((a) => a.required);
  contract.attachments = {
    required: obrigatorios.length > 0,
    minimumCount: obrigatorios.reduce((n, a) => n + (a.minFiles || 1), 0),
    documents: anexos.map((a) => ({ code: a.code, label: a.label })),
    component: null,
  };

  return contract;
}
