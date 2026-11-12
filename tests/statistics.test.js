const { test } = require('node:test');
const assert = require('node:assert/strict');
const { cohenKappa, datasetStatistics } = require('../lib/statistics');
const { categoricalReliability } = require('../lib/statistics');

test('Cohen uses separate rater marginals and reports the confusion matrix', () => {
  const result = cohenKappa([['Y', 'Y'], ['Y', 'Y'], ['Y', 'N'], ['N', 'N'], [undefined, 'N']]);
  assert.equal(result.observations, 4);
  assert.equal(result.rawAgreement, 0.75);
  assert.equal(result.kappa, 0.5);
  assert.deepEqual(result.confusionMatrix, [[1, 0], [1, 2]]);
});
test('undefined reliability is null, including empty and invariant data', () => {
  assert.equal(cohenKappa([]).kappa, null);
  assert.equal(cohenKappa([['Y', 'Y']]).kappa, null);
  assert.equal(cohenKappa([['Y', 'N'], ['N', 'Y']]).kappa, -1);
});
test('datasets remain separate and adjudication does not influence reliability', () => {
  const records = [{ id: 'r', dataset_id: 'd', adjudication: 'N' }, { id: 's' }];
  const annotations = [{ record_id: 'r', member_id: 'a', label: 'Y' }, { record_id: 'r', member_id: 'b', label: 'Y' }, { record_id: 's', member_id: 'a', label: 'Other' }];
  const result = datasetStatistics(records, annotations, ['a', 'b'], [{ id: 'd', name: 'Dataset' }]);
  assert.equal(result.datasets[0].rawAgreement, 1);
  assert.equal(result.datasets[1].observations, 0);
  assert.deepEqual(datasetStatistics(records, annotations, ['a', 'b', 'c'], []).datasets, []);
});

test('multi-rater, weighted and missing-data reliability use their own estimability rules', () => {
  const nominal = categoricalReliability([['Y','Y'], ['Y','Y'], ['Y','N'], ['N','N']], ['N','Y']);
  assert.ok(Math.abs(nominal.fleissKappa - 0.4666666666666667) < 1e-10);
  assert.ok(Math.abs(nominal.krippendorffAlphaNominal - 0.5333333333333333) < 1e-10);
  const multi = categoricalReliability([['A','A','A'], ['B','B','B'], ['A',null,'A']], ['A','B']);
  assert.equal(multi.kappa, null);
  assert.equal(multi.fleissKappa, 1);
  assert.equal(multi.fleissObservations, 2);
  assert.equal(multi.alphaObservations, 3);
  assert.equal(multi.krippendorffAlphaNominal, 1);
  const ordered = categoricalReliability([['low','low'], ['medium','high'], ['high','high']], ['low','medium','high'], { ordinal: true });
  assert.ok(ordered.weightedKappa > ordered.kappa);
  assert.equal(categoricalReliability([['A','A']], ['A']).krippendorffAlphaNominal, null);
});
