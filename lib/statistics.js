// Reliability uses independent submissions only; adjudicated labels are excluded.
function cohenKappa(pairs) {
  const usable = pairs.filter(pair => pair.length === 2 && pair.every(value => typeof value === 'string' && value.length));
  const labels = [...new Set(usable.flat())].sort();
  const confusionMatrix = labels.map(() => labels.map(() => 0));
  const index = new Map(labels.map((label, i) => [label, i]));
  for (const [a, b] of usable) confusionMatrix[index.get(a)][index.get(b)]++;
  const observations = usable.length;
  if (!observations) return { observations, labels, confusionMatrix, rawAgreement: null, kappa: null, reason: 'No paired submissions' };
  const rawAgreement = usable.filter(([a, b]) => a === b).length / observations;
  const expected = labels.reduce((sum, _, i) => {
    const row = confusionMatrix[i].reduce((a, b) => a + b, 0);
    const column = confusionMatrix.reduce((total, values) => total + values[i], 0);
    return sum + (row / observations) * (column / observations);
  }, 0);
  return { observations, labels, confusionMatrix, rawAgreement, kappa: expected >= 1 ? null : (rawAgreement - expected) / (1 - expected), reason: expected >= 1 ? 'No variation in paired labels' : null };
}

function datasetStatistics(records, annotations, annotatorIds, datasets) {
  // A fixed two-rater design is required. Do not silently select two of many raters.
  if (annotatorIds.length !== 2) return { reason: 'Cohen\'s kappa requires exactly two active annotators', datasets: [] };
  const values = new Map();
  for (const annotation of annotations) {
    if (!values.has(annotation.record_id)) values.set(annotation.record_id, new Map());
    values.get(annotation.record_id).set(annotation.member_id, annotation.label);
  }
  const groups = [...datasets.map(dataset => ({ id: dataset.id, name: dataset.name })), { id: null, name: 'Project records' }];
  return { reason: null, datasets: groups.filter(group => records.some(record => (record.dataset_id || null) === group.id)).map(group => ({
    ...group,
    ...cohenKappa(records.filter(record => (record.dataset_id || null) === group.id).map(record => annotatorIds.map(id => values.get(record.id)?.get(id)))),
  })) };
}

function categoricalReliability(rows, labels, { ordinal = false, weighting = 'quadratic' } = {}) {
  const usable = rows.map(row => row.map(value => value === undefined || value === null || value === '' ? null : String(value)));
  const raterCount = usable[0]?.length || 0;
  const complete = usable.filter(row => row.every(value => value !== null));
  const paired = raterCount === 2 ? cohenKappa(usable) : { observations: complete.length, labels: [], confusionMatrix: [], rawAgreement: null, kappa: null, reason: 'Cohen\'s kappa requires exactly two raters' };
  const categories = [...new Set([...labels.map(String), ...usable.flat().filter(value => value !== null)])];
  let fleiss = null, weightedKappa = null, alpha = null;
  if (raterCount >= 2 && complete.length) {
    const totals = new Map(categories.map(label => [label, 0])); let observed = 0;
    for (const row of complete) {
      const counts = new Map(); for (const value of row) { counts.set(value, (counts.get(value) || 0) + 1); totals.set(value, (totals.get(value) || 0) + 1); }
      observed += [...counts.values()].reduce((sum, n) => sum + n * (n - 1), 0) / (raterCount * (raterCount - 1));
    }
    observed /= complete.length;
    const expected = [...totals.values()].reduce((sum, n) => sum + (n / (complete.length * raterCount)) ** 2, 0);
    if (expected < 1) fleiss = (observed - expected) / (1 - expected);
    if (raterCount !== 2) paired.rawAgreement = complete.filter(row => row.every(value => value === row[0])).length / complete.length;
  }
  if (ordinal && raterCount === 2 && complete.length && categories.length > 1) {
    const distance = (a, b) => (Math.abs(categories.indexOf(a) - categories.indexOf(b)) / (categories.length - 1)) ** (weighting === 'linear' ? 1 : 2);
    const observed = complete.reduce((sum, [a, b]) => sum + distance(a, b), 0) / complete.length;
    let expected = 0;
    for (const [a] of complete) for (const [, b] of complete) expected += distance(a, b) / (complete.length ** 2);
    if (expected > 0) weightedKappa = 1 - observed / expected;
  }
  // Nominal alpha uses coincidence weighting so incomplete units with >=2 ratings
  // contribute without treating omitted answers as a label.
  const alphaUnits = usable.map(row => row.filter(value => value !== null)).filter(row => row.length >= 2);
  const pooled = new Map(); let total = 0, disagreement = 0;
  for (const row of alphaUnits) {
    const counts = new Map(); for (const value of row) { counts.set(value, (counts.get(value) || 0) + 1); pooled.set(value, (pooled.get(value) || 0) + 1); }
    total += row.length;
    disagreement += (row.length ** 2 - [...counts.values()].reduce((sum, n) => sum + n ** 2, 0)) / (row.length - 1);
  }
  if (total > 1) {
    const expected = (total ** 2 - [...pooled.values()].reduce((sum, n) => sum + n ** 2, 0)) / (total * (total - 1));
    if (expected > 0) alpha = 1 - (disagreement / total) / expected;
  }
  return { ...paired, fleissKappa: fleiss, fleissObservations: complete.length, weightedKappa, weighting: ordinal ? weighting : null, krippendorffAlphaNominal: alpha, alphaObservations: alphaUnits.length, alphaRatings: total };
}

module.exports = { cohenKappa, datasetStatistics, categoricalReliability };
