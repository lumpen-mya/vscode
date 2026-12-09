/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../base/browser/dom.js';
import { timeout } from '../../../../../base/common/async.js';
import { Separator } from '../../../../../base/common/actions.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { ChatSessionArchiveActionWording } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { IAutomationRun } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { IAutomationService } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { AgentsWindowMenus } from '../../../../browser/agentsWindowMenus.js';
import { AutomationHistorySection, registerAutomationHistoryItemActions } from '../../browser/automationRunHistory.js';
import { AutomationsModalContext } from '../../browser/automationsModalActions.js';
import { AutomationsModalHistory, IAutomationsModalRerun } from '../../browser/automationsModalHistory.js';
import { AutomationRerunState, getAutomationRerunBlockedReason } from '../../browser/automationsModalPresentation.js';
import { setupModalHistoryServices, tableAutomation, TableAutomationService } from './automationsTableTestUtils.js';

suite('Automation run history', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Runs whose sessions aren't available here: a running cloud run, a failed one whose session isn't loaded yet, a failed run only GitHub has, and a completed one. */
	function setup() {
		const container = dom.append(dom.getActiveDocument().body, dom.$('div'));
		container.style.width = '800px';
		store.add(toDisposable(() => container.remove()));
		const services = workbenchInstantiationService(undefined, store);
		setupModalHistoryServices(services, store);
		const contextKeyService = store.add(services.createInstance(ContextKeyService));
		services.stub(IContextKeyService, contextKeyService);
		for (const key of [AutomationsModalContext, ChatContextKeys.enabled, ChatAutomationsEnabledContext]) {
			key.bindTo(contextKeyService).set(true);
		}
		services.stub(IMenuService, store.add(services.createInstance(MenuService)));
		const contextMenus: IContextMenuMenuDelegate[] = [];
		services.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuMenuDelegate): void { contextMenus.push(delegate); }
		}());
		const automations = new class extends TableAutomationService {
			override canStopRun(run: IAutomationRun): boolean { return run.status === 'running'; }
		}();
		services.stub(IAutomationService, automations);
		const github = (id: string) => URI.parse(`https://github.com/owner/repo/tasks/${id}`);
		automations.automations.set([tableAutomation('running', 'Running'), tableAutomation('unloaded', 'Unloaded'), tableAutomation('external', 'GitHub only'), tableAutomation('completed', 'Completed')], undefined);
		automations.runs.set([
			{ id: 'running-run', automationId: 'running', status: 'running', trigger: 'manual', startedAt: '2026-02-01T13:00:00Z', externalResource: github('running') },
			{ id: 'unloaded-run', automationId: 'unloaded', status: 'failed', trigger: 'manual', startedAt: '2026-02-01T12:00:00Z', sessionResource: URI.parse('copilot-cloud-agent:/task/unloaded'), externalResource: github('unloaded') },
			{ id: 'external-run', automationId: 'external', status: 'failed', trigger: 'manual', startedAt: '2026-02-01T11:00:00Z', externalResource: github('external') },
			{ id: 'completed-run', automationId: 'completed', status: 'completed', trigger: 'manual', startedAt: '2026-02-01T10:00:00Z', externalResource: github('completed') },
		], undefined);
		const rows = () => [...container.querySelectorAll<HTMLElement>('.automations-temporary-run')];
		const row = (title: string) => rows().find(row => row.querySelector('.session-title')?.textContent === title);
		/** Each row's actions by the row's title, as their accessible names and whether they are disabled. */
		const actions = () => Object.fromEntries(rows().map(row => [
			row.querySelector('.session-title')?.textContent,
			[...row.querySelectorAll<HTMLElement>('.action-label')].map(label => `${label.getAttribute('aria-label')}${label.classList.contains('disabled') ? ' (disabled)' : ''}`),
		]));
		/** The actions of the context menu a row opens, or undefined when it opens none. */
		const openContextMenu = (row: HTMLElement | undefined) => {
			contextMenus.length = 0;
			row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
			return contextMenus.at(-1)?.getActions?.();
		};
		/** Each row's context menu by the row's title, as its actions' labels, separators and whether they are disabled. */
		const contextMenu = () => Object.fromEntries(rows().map(row => [
			row.querySelector('.session-title')?.textContent,
			openContextMenu(row)?.map(action => action.id === Separator.ID ? '---' : `${action.label}${action.enabled ? '' : ' (disabled)'}`),
		]));
		const runAgain = (title: string) => row(title)?.querySelector<HTMLElement>('.action-label.codicon-refresh');
		const contextMenuRunAgain = (title: string) => openContextMenu(row(title))?.find(action => action.label === 'Run Again');
		return { container, services, automations, actions, contextMenu, runAgain, contextMenuRunAgain };
	}

	test('the modal offers its guarded Run Again for the exact failed run on rows without a session, inline and in their context menu beside their own actions', async () => {
		const { container, services, actions, contextMenu, runAgain, contextMenuRunAgain } = setup();
		// The history's own row commands share the modal's menus, but a row without a session offers its own in their place.
		store.add(registerAutomationHistoryItemActions(ChatSessionArchiveActionWording.Archive, AgentsWindowMenus.AutomationsModalHistoryItem, AgentsWindowMenus.AutomationsModalHistoryContext, { group: '4_manage', order: 2 }));
		const state = observableValue<AutomationRerunState>('rerunState', 'available');
		const reran: string[] = [];
		const rerun: IAutomationsModalRerun = {
			getState: (run, reader) => run.status === 'failed' ? state.read(reader) : undefined,
			rerun: async run => { reran.push(run.id); },
		};
		const history = store.add(services.createInstance(AutomationsModalHistory, container, container, async () => { }, rerun));
		history.showAllAutomations();
		const available = { inline: actions(), contextMenu: contextMenu() };
		runAgain('Unloaded')?.click();
		await timeout(0);
		await contextMenuRunAgain('GitHub only')?.run();
		state.set('starting', undefined);
		const starting = actions();
		state.set('oneTime', undefined);
		runAgain('GitHub only')?.click();
		await timeout(0);

		const blocked = `${getAutomationRerunBlockedReason('oneTime')} (disabled)`;
		assert.deepStrictEqual({ available, reran, starting, blocked: { inline: actions(), contextMenu: contextMenu() } }, {
			available: {
				inline: { 'Running': ['Stop'], 'Unloaded': ['Run Again', 'Archive'], 'GitHub only': ['Run Again'], 'Completed': [] },
				contextMenu: {
					'Running': ['Open on GitHub', 'Stop'],
					'Unloaded': ['Open on GitHub', 'Run Again', '---', 'Archive'],
					'GitHub only': ['Open on GitHub', 'Run Again'],
					'Completed': ['Open on GitHub'],
				},
			},
			reran: ['unloaded-run', 'external-run'],
			starting: { 'Running': ['Stop'], 'Unloaded': ['Run Again (disabled)', 'Archive'], 'GitHub only': ['Run Again (disabled)'], 'Completed': [] },
			blocked: {
				inline: { 'Running': ['Stop'], 'Unloaded': [blocked, 'Archive'], 'GitHub only': [blocked], 'Completed': [] },
				contextMenu: {
					'Running': ['Open on GitHub', 'Stop'],
					'Unloaded': ['Open on GitHub', 'Run Again (disabled)', '---', 'Archive'],
					'GitHub only': ['Open on GitHub', 'Run Again (disabled)'],
					'Completed': ['Open on GitHub'],
				},
			},
		});
	});

	test('the default history keeps its own actions, and no context menu, on rows without a session', () => {
		const { container, services, automations, actions, contextMenu } = setup();
		const history = store.add(services.createInstance(AutomationHistorySection, container, container, observableValue('markingAllRead', false), {}));
		store.add(autorun(reader => history.render(automations.runs.read(reader), new Map(), reader)));

		assert.deepStrictEqual({ inline: actions(), contextMenu: contextMenu() }, {
			inline: {
				'Running': ['Open on GitHub', 'Stop'],
				'Unloaded': ['Open on GitHub', 'Archive'],
				'GitHub only': ['Open on GitHub'],
				'Completed': ['Open on GitHub'],
			},
			contextMenu: { 'Running': undefined, 'Unloaded': undefined, 'GitHub only': undefined, 'Completed': undefined },
		});
	});
});
