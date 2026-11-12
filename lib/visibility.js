function archived(snapshot, kind, id) {
  return (snapshot?.events||[]).filter(event => ['entity_archived','entity_restored'].includes(event.type) && event.entity_type === kind && event.entity_id === id).at(-1)?.type === 'entity_archived';
}
module.exports = { archived };
