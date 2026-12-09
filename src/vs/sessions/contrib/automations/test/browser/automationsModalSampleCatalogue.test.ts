/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as dom from '../../../../../base/browser/dom.js';
import { ActionRunner } from '../../../../../base/common/actions.js';
import { Event } from '../../../../../base/common/event.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMenuService } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IExtensionRemoteAgentHostsService } from '../../../../../platform/agentHost/common/extensionRemoteAgentHosts.js';
import { IMissionControlEnvironmentService } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IRemoteAgentHostService } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { IWSLRemoteAgentHostService } from '../../../../../platform/agentHost/common/wslRemoteAgentHost.js';
import { CommandsRegistry, ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuMenuDelegate, IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import Severity from '../../../../../base/common/severity.js';
import { INotificationHandle, INotificationService, IPromptChoice, NoOpNotification, NotificationMessage } from '../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../platform/notification/test/common/testNotificationService.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { AutomationTarget } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { IAutomationDialogService } from '../../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { AutomationCatalogueState, IAutomationService } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IChatViewFactory } from '../../../../../workbench/contrib/sessions/browser/chatViewFactory.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { AutomationCommands } from '../../browser/automationCommands.js';
import { SampleAutomationService } from '../../browser/automationsModalSampleCatalogue.js';
import { AutomationsModalWidget } from '../../browser/automationsModalWidget.js';
import { setupModalHistoryServices, TableAutomationService, TableEnvironmentService, TableExtensionRemoteHostsService, TableRemoteService, TableWslService } from './automationsTableTestUtils.js';
import { createDragEvent, fileDataTransfer } from './automationDragTestUtils.js';

suite('Automations modal sample catalogue', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** The sample catalogue without its pretend refresh delay, so opening the modal leaves no timer running. */
	class TestSampleAutomationService extends SampleAutomationService {
		override async refresh(): Promise<void> { }
	}

	class TestAutomationService extends TableAutomationService {
		override readonly historyState = observableValue<AutomationCatalogueState>(this, 'ready');
		override readonly isRefreshing = observableValue(this, false);
	}

	/** Opens the modal over `automationService`, where the import command records its services instead of opening a file picker. */
	function openModal(automationService: IAutomationService) {
		const container = dom.append(dom.getActiveDocument().body, dom.$('div'));
		container.style.width = '1100px';
		container.style.height = '560px';
		store.add(toDisposable(() => container.remove()));
		const services = workbenchInstantiationService(undefined, store);
		setupModalHistoryServices(services, store);
		services.stub(IAutomationService, automationService);
		const globalDialogService = new class extends mock<IAutomationDialogService>() { }();
		services.stub(IAutomationDialogService, globalDialogService);
		services.stub(IChatViewFactory, { inputEditorOptions: undefined });
		const menus: (IContextMenuDelegate | IContextMenuMenuDelegate)[] = [];
		services.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: IContextMenuDelegate | IContextMenuMenuDelegate): void { menus.push(delegate); }
		}());
		const notifications: { readonly choices: IPromptChoice[]; closed: boolean }[] = [];
		services.stub(INotificationService, new class extends TestNotificationService {
			override prompt(_severity: Severity, _message: NotificationMessage, choices: IPromptChoice[]): INotificationHandle {
				const notification = { choices, closed: false };
				notifications.push(notification);
				return new class extends NoOpNotification {
					override close(): void { notification.closed = true; }
				}();
			}
		}());
		services.stub(IRemoteAgentHostService, new TableRemoteService());
		services.stub(IMissionControlEnvironmentService, new TableEnvironmentService());
		services.stub(IExtensionRemoteAgentHostsService, new TableExtensionRemoteHostsService());
		services.stub(IWSLRemoteAgentHostService, new TableWslService());
		services.stub(IConfigurationService, new TestConfigurationService({ chat: { automations: { enabled: true } } }));
		const contextKeyService = store.add(services.createInstance(ContextKeyService));
		services.stub(IContextKeyService, contextKeyService);
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		ChatAutomationsEnabledContext.bindTo(contextKeyService).set(true);
		const globalCommands: string[] = [];
		services.stub(ICommandService, new class extends mock<ICommandService>() {
			override readonly onWillExecuteCommand = Event.None;
			override readonly onDidExecuteCommand = Event.None;
			override async executeCommand<T>(id: string): Promise<T> {
				globalCommands.push(id);
				return undefined as T;
			}
		}());
		services.stub(IMenuService, store.add(services.createInstance(MenuService)));
		const imports: { readonly sample: boolean; readonly globalDialog: boolean }[] = [];
		store.add(CommandsRegistry.registerCommand(AutomationCommands.import.id, accessor => {
			imports.push({ sample: accessor.get(IAutomationService) instanceof SampleAutomationService, globalDialog: accessor.get(IAutomationDialogService) === globalDialogService });
		}));
		const widget = store.add(services.createInstance(AutomationsModalWidget, container, async () => { }, async () => { }));
		widget.layout();
		/** Drops a file that isn't an automation file, which shows a notification offering Import Automation. */
		const dropUnsupportedFile = () => {
			widget.domNode.dispatchEvent(createDragEvent(dom.EventType.DROP, fileDataTransfer(new File(['x'], 'notes.md', { type: 'text/markdown' }))));
			const notification = notifications.at(-1);
			const importChoice = notification?.choices.find(choice => choice.label === 'Import Automation...');
			assert.ok(notification && importChoice);
			return { notification, importChoice };
		};
		return {
			widget,
			globalCommands,
			imports,
			dropUnsupportedFile,
			/** Chooses Import Automation from the Create Manually dropdown. */
			importFromCreateDropdown: async () => {
				const dropdown = container.querySelector<HTMLElement>('.monaco-button-dropdown .monaco-dropdown-button');
				assert.ok(dropdown);
				dropdown.click();
				const menu = menus.at(-1);
				const importAction = menu?.getActions?.().find(action => action.id === AutomationCommands.import.id);
				assert.ok(menu && importAction);
				// Like the context menu, the choice runs through the menu's runner, or a runner of the menu's own.
				await (menu.actionRunner ?? store.add(new ActionRunner())).run(importAction);
			},
			/** Chooses Import Automation in the notification about a dropped file that isn't an automation file. */
			importFromDropNotification: () => dropUnsupportedFile().importChoice.run(),
		};
	}

	test('Import Automation in the sample catalogue\'s create dropdown and drop notification imports into the sample catalogue', async () => {
		const modal = openModal(store.add(new TestSampleAutomationService()));
		await modal.importFromCreateDropdown();
		modal.importFromDropNotification();
		assert.deepStrictEqual({ globalCommands: modal.globalCommands, imports: modal.imports }, {
			globalCommands: [],
			imports: [{ sample: true, globalDialog: false }, { sample: true, globalDialog: false }],
		});
	});

	test('Import Automation in the create dropdown and drop notification still runs the global command over real automations', async () => {
		const modal = openModal(new TestAutomationService());
		await modal.importFromCreateDropdown();
		modal.importFromDropNotification();
		assert.deepStrictEqual({ globalCommands: modal.globalCommands, imports: modal.imports }, {
			globalCommands: [AutomationCommands.import.id, AutomationCommands.import.id],
			imports: [],
		});
	});

	for (const sample of [true, false]) {
		test(sample
			? 'closing the modal closes the sample catalogue\'s drop notification, whose Import Automation no longer imports'
			: 'closing the modal keeps its drop notification over real automations, whose Import Automation still runs the global command', () => {
			const modal = openModal(sample ? store.add(new TestSampleAutomationService()) : new TestAutomationService());
			const { notification, importChoice } = modal.dropUnsupportedFile();
			modal.widget.dispose();
			importChoice.run();
			assert.deepStrictEqual({ closed: notification.closed, globalCommands: modal.globalCommands, imports: modal.imports }, sample
				? { closed: true, globalCommands: [], imports: [] }
				: { closed: false, globalCommands: [AutomationCommands.import.id], imports: [] });
		});
	}

	test('saving an edit changes a sample automation\'s workspace and harness, and a patch without a target keeps it', async () => {
		const service = store.add(new TestSampleAutomationService());
		const before = service.getAutomation('sample-deps');
		assert.ok(before);
		const target: AutomationTarget = { kind: 'workspace', folderUri: URI.file('/Users/sample/Code/contoso-api'), providerId: before.target.providerId, sessionTypeId: 'codex', isolation: { kind: 'worktree', branch: 'nightly' } };
		const saved = await service.updateAutomationIfUnchanged(before.id, { name: before.name, prompt: before.prompt, target });
		await service.updateAutomation(before.id, { prompt: 'Check for outdated dependencies.' });
		assert.deepStrictEqual({
			saved: saved.kind === 'updated' ? saved.automation.target : undefined,
			kept: service.getAutomation(before.id)?.target,
			listed: service.automations.get().find(automation => automation.id === before.id)?.target,
		}, { saved: target, kept: target, listed: target });
	});
});
