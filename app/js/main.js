// main.js - browser entry point. Wires the store, orchestrator and UI.
// Loaded from index.html with <script type="module">.

import { Store } from './store.js';
import { Orchestrator } from './orchestrator.js';
import { mountApp } from './ui.js';

const store = new Store();
const orchestrator = new Orchestrator({ store });

const headerEl = document.getElementById('app-header');
const mainEl = document.getElementById('app');

mountApp(headerEl, mainEl, orchestrator);
