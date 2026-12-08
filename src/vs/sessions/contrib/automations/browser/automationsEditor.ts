/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DisposableStore, markAsSingleton, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { AccessibleViewRegistry, IAccessibleViewImplementation } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService, IScopedContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ServiceCollection } from '../../../../platform/instantiation/common/serviceCollection.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../workbench/browser/editor.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { getManagementModalAccessibilityHelp } from '../../../../workbench/browser/managementModal/managementModal.js';
import { EditorExtensions, IEditorOpenContext } from '../../../../workbench/common/editor.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { CHAT_AUTOMATIONS_ENABLED_SETTING } from '../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IEditorGroup } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { ISessionsService } from '../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { AUTOMATIONS_MODAL_SETTING, AutomationsEditorInput } from './automationsEditorInput.js';
import { AutomationCommands } from './automationCommands.js';
import { AutomationsModalWidget, IAutomationsModalViewState } from './automationsModalWidget.js';
import { AUTOMATIONS_MODAL_SAMPLE_CATALOGUE_SETTING, SampleAutomationService } from './automationsModalSampleCatalogue.js';
import { IAutomationService } from '../../../../workbench/contrib/chat/common/automations/automationService.js';

const AutomationsEditorFocusedContext = new RawContextKey<boolean>('automationsEditorFocused', false);

export class AutomationsEditor extends EditorPane {
	static readonly ID = 'sessions.editor.automations';
	private container: HTMLElement | undefined;
	private scopedContext: IScopedContextKeyService | undefined;
	private widgetInstantiationService: IInstantiationService | undefined;
	private readonly widget = this._register(new MutableDisposable<AutomationsModalWidget>());
	/** Where the modal was when it last closed in this window, so reopening it returns there. */
	private static viewState: IAutomationsModalViewState | undefined;
	/** Prototype only: the sample catalogue's services for this editor, alive while the widget uses them. */
	private readonly sample = this._register(new MutableDisposable<DisposableStore>());
	private sampleInstantiationService: IInstantiationService | undefined;
	/** Prototype only: the sample catalogue itself, kept for the window until the setting changes. */
	private static sampleService: SampleAutomationService | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ICommandService private readonly commandService: ICommandService,
		@IEditorService private readonly editorService: IEditorService,
		@ISessionsService private readonly sessionsService: ISessionsService,
		@ILogService private readonly logService: ILogService,
	) {
		super(AutomationsEditor.ID, group, telemetryService, themeService, storageService);
		this._register(configurationService.onDidChangeConfiguration(event => {
			if ([AUTOMATIONS_MODAL_SETTING, CHAT_AUTOMATIONS_ENABLED_SETTING, ChatAIDisabledSettingId, AUTOMATIONS_MODAL_SAMPLE_CATALOGUE_SETTING].some(key => event.affectsConfiguration(key))) {
				if (event.affectsConfiguration(AUTOMATIONS_MODAL_SAMPLE_CATALOGUE_SETTING)) {
					this.clearWidget();
					this.clearSample();
				}
				this.updateWidget();
				if (!this.isEnabled() && this.input) {
					void this.editorService.closeEditor({ editor: this.input, groupId: this.group.id }).catch(error => {
						this.logService.error('[AutomationsEditor] Failed to close disabled modal', error);
					});
				}
			}
		}));
	}

	override get scopedContextKeyService(): IContextKeyService | undefined { return this.scopedContext; }

	protected override createEditor(parent: HTMLElement): void {
		this.container = dom.append(parent, dom.$('.automations-modal-editor'));
		this.scopedContext = this._register(this.contextKeyService.createScoped(this.container));
		AutomationsEditorFocusedContext.bindTo(this.scopedContext).set(true);
		this.widgetInstantiationService = this._register(this.instantiationService.createChild(new ServiceCollection([IContextKeyService, this.scopedContext])));
	}

	override async setInput(input: AutomationsEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (!token.isCancellationRequested) {
			this.updateWidget();
		}
	}

	protected override setEditorVisible(visible: boolean): void {
		if (visible) {
			this.updateWidget();
		} else {
			this.clearWidget();
		}
	}

	override clearInput(): void {
		this.clearWidget();
		super.clearInput();
	}

	private updateWidget(): void {
		if (!this.container || !this.widgetInstantiationService || !this.input) {
			return;
		}
		if (!this.isEnabled() || !this.isVisible()) {
			this.clearWidget();
			return;
		}
		if (!this.widget.value) {
			let instantiationService = this.widgetInstantiationService;
			if (this.configurationService.getValue<boolean>(AUTOMATIONS_MODAL_SAMPLE_CATALOGUE_SETTING) === true) {
				// The sample catalogue lasts for the window, like the saved place, so a run started from it or a sample dev box
				// connected from it is still there when the modal reopens.
				AutomationsEditor.sampleService ??= markAsSingleton(new SampleAutomationService());
				if (!this.sample.value || !this.sampleInstantiationService) {
					const sample = this.sample.value = new DisposableStore();
					this.sampleInstantiationService = sample.add(this.widgetInstantiationService.createChild(new ServiceCollection([IAutomationService, AutomationsEditor.sampleService])));
				}
				instantiationService = this.sampleInstantiationService;
			} else {
				this.clearSample();
			}
			this.widget.value = instantiationService.createInstance(AutomationsModalWidget, this.container, async () => {
				if (this.input) {
					await this.editorService.closeEditor({ editor: this.input, groupId: this.group.id });
				}
				await this.commandService.executeCommand(AutomationCommands.createWithAgent.id, { skipIntroduction: true });
			}, async resource => {
				if (this.input) {
					await this.editorService.closeEditor({ editor: this.input, groupId: this.group.id });
				}
				await this.sessionsService.openSession(resource, { preserveFocus: false, source: 'automation' });
			});
			if (AutomationsEditor.viewState) {
				this.widget.value.restoreViewState(AutomationsEditor.viewState);
			}
		}
		this.widget.value.layout();
	}

	private clearWidget(): void {
		if (this.widget.value) {
			AutomationsEditor.viewState = this.widget.value.getViewState();
		}
		this.widget.clear();
	}

	private clearSample(): void {
		this.sample.clear();
		this.sampleInstantiationService = undefined;
		AutomationsEditor.sampleService?.dispose();
		AutomationsEditor.sampleService = undefined;
	}

	override dispose(): void {
		this.clearWidget();
		super.dispose();
	}

	private isEnabled(): boolean {
		return this.configurationService.getValue<boolean>(AUTOMATIONS_MODAL_SETTING) === true
			&& this.configurationService.getValue<boolean>(CHAT_AUTOMATIONS_ENABLED_SETTING) === true
			&& !this.configurationService.getValue<boolean>(ChatAIDisabledSettingId);
	}

	override focus(): void {
		super.focus();
		this.widget.value?.focus();
	}

	getAccessibilityContent(): string { return this.widget.value?.getAccessibilityContent() ?? ''; }

	layout(dimension: dom.Dimension): void {
		if (this.container) {
			dom.size(this.container, dimension.width, dimension.height);
			this.widget.value?.layout();
		}
	}
}

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(AutomationsEditor, AutomationsEditor.ID, localize('automations.modal.name', "Automations")),
	[new SyncDescriptor(AutomationsEditorInput)],
);

class AutomationsModalAccessibleView implements IAccessibleViewImplementation {
	readonly priority = 125;
	readonly name = 'automations-modal';
	readonly when = AutomationsEditorFocusedContext;
	constructor(readonly type: AccessibleViewType) { }

	getProvider(accessor: ServicesAccessor): AccessibleContentProvider | undefined {
		const editor = accessor.get(IEditorService).activeEditorPane;
		if (!(editor instanceof AutomationsEditor)) {
			return undefined;
		}
		const focused = dom.getActiveElement();
		return new AccessibleContentProvider(
			AccessibleViewProviderId.Automations,
			{ type: this.type },
			() => this.type === AccessibleViewType.Help ? [
				localize('automations.modal.help.overview', "You are in the Automations modal. It uses the same provider-owned automations as the default view. Closing the modal does not stop automations."),
				localize('automations.modal.help.navigation', "The sidebar lists Session history and Templates, then the automation categories. The modal opens on Session history, then reopens where you left it in this window. Every page offers Create with Agent and Create Manually. On a category, the filters are the state filter, the environments, workspace and harness filters when they show, Refresh, and search. In the state filter, use Left and Right Arrow to move between options."),
				...getManagementModalAccessibilityHelp(),
				localize('automations.modal.help.filters', "The state filter starts on Enabled, which lists automations that are on and haven't ended, including ones on a host VS Code can't reach right now. Disabled lists automations that are off or whose end date passed. An automation moves to Disabled within a minute of its end date passing, even before its host reports that it turned off. All lists every automation. An automation you open or change stays in the list until you change the filter or category. Changing the filter never changes an automation. When it shows, the environments button lists where automations run, with their counts and how many remotes are connected; choose one to filter the table, connect a remote that isn't connected, or open Manage Remotes. The workspace and harness filters show when automations differ in them. One-time automations are scheduled messages, so they aren't listed."),
				localize('automations.modal.help.sorting', "Select a column header to sort by it, and select it again to reverse the order. Name and Runs on sort from A to Z, Schedule by the next run with the soonest first, and Last run with the newest first. The Enabled column doesn't sort; the state filter covers it."),
				localize('automations.modal.help.status', "The top bar shows loading and host problems, with details on hover and in the Accessible View. Errors from refreshing or reading automations show when there are cloud automations. Remotes that aren't connected are counted in the environments button instead. Refresh loads automations again and shows progress until it finishes."),
				localize('automations.modal.help.actions', "The Enabled column contains switches. A switch that can't be changed, such as for an automation on a host VS Code can't reach, keeps showing the automation's saved state and explains why in its hover and accessible name; VS Code can't tell whether an unreachable host is running it. An automation whose end date passed reads Ended, and its switch still shows its saved state. Schedules are described in words; hover a schedule for its cron expression, time zone, and next run. Each row ends with Run Now, Edit and More Actions, which show on hover, selection or keyboard focus. Select Last run to open that run's session, or its page on GitHub for a cloud run without one. Right-click a row or press Shift+F10 on the focused row for its context menu. Edit opens the form beside the list with the automation's saved values; Save applies your changes, and Cancel or Escape closes the form without saving. Run requests execution from the automation's provider; Last run updates when the provider publishes progress. Delete asks for confirmation before removing the automation, its run history, and associated sessions. Escape dismisses the menu and returns focus to the table. Create with Agent closes the modal and starts a new chat with /automate, where you describe the automation. Create Manually opens the form beside the list; its dropdown offers Import Automation. On Templates, select a template to open the form with its values. View options offers Refresh cloud automations, Show automations created by others when available, and Switch to Previous View."),
				localize('automations.modal.help.history', "Session history lists the sessions automations started, newest first, and the details pane lists the ones the selected automation started, once it has started one. Sessions that can open are buttons: use Tab to move between them, and Enter or Space to open one. Opening a session closes the modal and opens that exact session. A failed session offers Run Again, inline and in its context menu, which runs its automation again unless a request is already pending; when it can't run again, such as for a one-time automation, Run Again is unavailable and says why. The list updates as providers publish runs and sessions become available. Loading and error messages mean it may be incomplete. Closing details stops observing it."),
				localize('automations.modal.help.historyPages', "The sessions list initially shows the ten most recent sessions, plus sessions that are running or need input. Activate Show More to reveal twenty more and focus the first newly shown session. No sessions are deleted."),
				localize('automations.modal.help.moreActions', "The row context menu also offers Open Latest Session, Open on GitHub, Duplicate, Export, and Remove end date when applicable. Run remains unavailable while its request is pending or waiting for history."),
				localize('automations.modal.help.scope', "Switch to Previous View in View options turns off chat.automations.modal and returns to the cards and history view in place."),
			].join('\n') : editor.getAccessibilityContent(),
			() => { if (dom.isHTMLElement(focused) && focused.isConnected) { focused.focus(); } else { editor.focus(); } },
			AccessibilityVerbositySettingId.Automations,
		);
	}
}

AccessibleViewRegistry.register(new AutomationsModalAccessibleView(AccessibleViewType.Help));
AccessibleViewRegistry.register(new AutomationsModalAccessibleView(AccessibleViewType.View));
