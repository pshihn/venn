import { VennSetElement, registerVennSet } from './venn-set';
import { VennZoneElement, registerVennZone } from './venn-zone';
import { VennDiagramElement, registerVennDiagram } from './venn-diagram';

export { VennSetElement, registerVennSet } from './venn-set';
export { VennZoneElement, registerVennZone } from './venn-zone';
export { VennDiagramElement, registerVennDiagram } from './venn-diagram';

export function registerAllElements(): void {
  registerVennSet();
  registerVennZone();
  registerVennDiagram();
}

// Auto-register in browser environments
if (typeof customElements !== 'undefined') {
  registerAllElements();
}

declare global {
  interface HTMLElementTagNameMap {
    'venn-diagram': VennDiagramElement;
    'venn-set': VennSetElement;
    'venn-zone': VennZoneElement;
  }
}
