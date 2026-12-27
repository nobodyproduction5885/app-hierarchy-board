import { emptyBoard, validateBoard } from './model.mjs';
export function exampleBoard() {
    const board = emptyBoard('Repository landscape');
    board.id = 'board-example';
    const groups = [
        { id: 'development', label: 'Development tools', color: 'blue', x: 40, y: 40, names: ['demo-build-tools', 'demo-packager', 'demo-plugins', 'demo-library'] },
        { id: 'agents', label: 'MCP & agents', color: 'violet', x: 430, y: 40, names: ['demo-forms', 'demo-checker', 'demo-index', 'demo-lessons'] },
        { id: 'apps', label: 'Applications', color: 'teal', x: 40, y: 370, names: ['demo-calendar', 'demo-notebook', 'demo-glossary', 'demo-tasks'] },
        { id: 'websites', label: 'Websites', color: 'amber', x: 430, y: 370, names: ['demo-website', 'Personal site', 'Learning resources'] }
    ];
    for (const g of groups) {
        board.nodes.push({ id: g.id, kind: 'container', label: g.label, parentId: null, color: g.color, data: {}, notes: 'Example category. Rename or replace it with your own.', tags: [] });
        board.layout[g.id] = { x: g.x, y: g.y, width: 350, height: 280 };
        g.names.forEach((name, i) => { const id = `example-${g.id}-${i}`; board.nodes.push({ id, kind: 'item', label: name, parentId: g.id, color: g.color, data: { example: true }, notes: 'Example entry; not a live GitHub inventory.', tags: [] }); board.layout[id] = { x: 20, y: 74 + i * 46 }; });
    }
    ['demo-world', 'demo-design', 'New project idea'].forEach((name, i) => { const id = `example-unsorted-${i}`; board.nodes.push({ id, kind: 'item', label: name, parentId: null, color: 'slate', data: { example: true }, notes: 'Example entry; not a live GitHub inventory.', tags: [] }); board.layout[id] = { x: 820, y: 100 + i * 58 }; });
    return validateBoard(board);
}
