/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../base/browser/dom.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAutomationRun } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationCatalogueState, IAutomationService } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { setShowSharedAutomationsByOthers } from '../../../../../workbench/contrib/chat/common/automations/automationViewState.js';
import { SESSIONS_SEND_LATER_ENABLED_SETTING } from '../../../../../workbench/contrib/sessions/common/sessionConfig.js';
import { SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { createTestSession } from '../../../sessions/test/browser/sessionsListTestUtils.js';
import { AutomationsModalHistory } from '../../browser/automationsModalHistory.js';
import { setupModalHistoryServices, tableAutomation, TableAutomationService } from './automationsTableTestUtils.js';

suite('Automations modal history', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('Session history follows the table\'s visibility, counts each listed session once and names its scope', async () => {
		const container = dom.append(dom.getActiveDocument().body, dom.$('div'));
		container.style.width = '800px';
		store.add(toDisposable(() => container.remove()));
		const services = workbenchInstantiationService(undefined, store);
		const { sessions } = setupModalHistoryServices(services, store);
		const configurationService = new TestConfigurationService();
		services.stub(IConfigurationService, configurationService);
		services.stub(IContextKeyService, store.add(services.createInstance(ContextKeyService)));
		const automations = new class extends TableAutomationService {
			override readonly historyState = observableValue<AutomationCatalogueState>(this, 'ready');
		}();
		services.stub(IAutomationService, automations);
		await configurationService.setUserConfiguration(SESSIONS_SEND_LATER_ENABLED_SETTING, true);

		const session = (title: string, resourceId: string) => createTestSession(title, { resourceId, status: SessionStatus.Completed }).session;
		const alphaSession = session('Alpha run', 'local/alpha');
		const sharedSession = session('Shared run', 'cloud/shared');
		const laterSession = session('Later chat run', 'local/later');
		sessions.sessions = [alphaSession, sharedSession, laterSession];
		automations.automations.set([
			tableAutomation('alpha', 'Alpha'),
			tableAutomation('bravo', 'Bravo'),
			tableAutomation('shared', 'Shared by someone else', { ownership: 'repository', isCreatedByCurrentUser: false }),
			tableAutomation('later', 'Later chat', { purpose: 'scheduledChat' }),
		], undefined);
		const run = (id: string, automationId: string, startedAt: string, overrides: Partial<IAutomationRun> = {}): IAutomationRun => ({ id, automationId, status: 'completed', trigger: 'manual', startedAt, ...overrides });
		automations.runs.set([
			run('alpha-first', 'alpha', '2026-02-01T10:00:00Z', { sessionResource: alphaSession.resource }),
			// A later run continues the same session, which the list shows once.
			run('alpha-continued', 'alpha', '2026-02-01T12:00:00Z', { sessionResource: alphaSession.resource }),
			// Neither a session here nor a link, so the list can't show it.
			run('bravo-unavailable', 'bravo', '2026-02-01T09:00:00Z'),
			// Only on GitHub, so the list shows it without a session.
			run('bravo-cloud', 'bravo', '2026-02-01T11:00:00Z', { status: 'failed', externalResource: URI.parse('https://github.com/owner/repo/tasks/1') }),
			run('shared', 'shared', '2026-02-01T13:00:00Z', { sessionResource: sharedSession.resource }),
			run('later', 'later', '2026-02-01T14:00:00Z', { sessionResource: laterSession.resource, purpose: 'scheduledChat' }),
		], undefined);

		const history = store.add(services.createInstance(AutomationsModalHistory, container, container, async () => { }, undefined));
		history.showAllAutomations();
		const state = () => ({
			label: container.querySelector('.automations-modal-history')?.getAttribute('aria-label'),
			count: container.querySelector('.automations-modal-section-count')?.textContent,
			listed: [...container.querySelectorAll('.automations-modal-history .session-title')].map(title => title.textContent),
			// Each Accessible View line starts with the heading or a session's title.
			accessible: history.getAccessibilityContent().split('\n').map(line => line.split('. ')[0]),
		});
		const sendLaterOn = state();
		await configurationService.setUserConfiguration(SESSIONS_SEND_LATER_ENABLED_SETTING, false);
		configurationService.onDidChangeConfigurationEmitter.fire({
			affectsConfiguration: key => key === SESSIONS_SEND_LATER_ENABLED_SETTING,
			affectedKeys: new Set([SESSIONS_SEND_LATER_ENABLED_SETTING]),
			change: { keys: [SESSIONS_SEND_LATER_ENABLED_SETTING], overrides: [] },
			source: ConfigurationTarget.USER,
		});
		const sendLaterOff = state();
		setShowSharedAutomationsByOthers(services.get(IStorageService), true);
		const sharedShown = state();
		history.setAutomation('alpha');

		assert.deepStrictEqual({ sendLaterOn, sendLaterOff, sharedShown, selected: state() }, {
			sendLaterOn: {
				label: 'Sessions started by automations', count: '2', listed: ['Alpha run', 'Bravo'],
				accessible: ['Sessions started by automations', 'Alpha run', 'Bravo'],
			},
			sendLaterOff: {
				label: 'Sessions started by automations', count: '3', listed: ['Later chat run', 'Alpha run', 'Bravo'],
				accessible: ['Sessions started by automations', 'Later chat run', 'Alpha run', 'Bravo'],
			},
			sharedShown: {
				label: 'Sessions started by automations', count: '4', listed: ['Later chat run', 'Shared run', 'Alpha run', 'Bravo'],
				accessible: ['Sessions started by automations', 'Later chat run', 'Shared run', 'Alpha run', 'Bravo'],
			},
			selected: {
				label: 'Sessions started by this automation', count: '1', listed: ['Alpha run'],
				accessible: ['Sessions started by Alpha', 'Alpha run'],
			},
		});
	});
});
