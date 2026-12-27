import fixture from './renderer-parity.json' with { type: 'json' };

// Synthetic test data only; application initialization remains in the service.
export function parityWorkspace() {
  const board = structuredClone(fixture.board);
  return {
    version: 1, sequence: 0,
    boards: { [board.id]: { board, undo: [], redo: [], history: [], agentAccess: false } },
    proposals: [],
  };
}
