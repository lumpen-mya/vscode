/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { constObservable, derived, IObservable, observableValue } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { IAutomationDescriptor, IAutomationRun, IAutomationSchedule } from '../../../../workbench/contrib/chat/common/automations/automation.js';
import { AutomationCatalogueState, IAutomationProviderConfiguration, IAutomationProviderDescriptor, IAutomationRunRequestResult, IAutomationService, ICreateAutomationOptions, IGuardedAutomationUpdateResult, IUpdateAutomationOptions } from '../../../../workbench/contrib/chat/common/automations/automationService.js';
import { LOCAL_AGENT_HOST_PROVIDER_ID } from '../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { ICreateNewSessionOptions, IProviderSessionType, ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IAutomationSampleResult } from './automationsModalSampleResults.js';

/**
 * Prototype only: replaces the Automations modal's catalogue with invented automations on This Computer, two dev
 * boxes (one disconnected until you connect it) and GitHub, so a demo can show every environment, harness and result
 * without touching real automations. Nothing here runs an agent.
 */
export const AUTOMATIONS_MODAL_SAMPLE_CATALOGUE_SETTING = 'chat.automations.sampleCatalogue';

export type SampleEnvironmentState = 'connected' | 'connecting' | 'disconnected';

export interface ISampleEnvironment {
	readonly id: string;
	readonly label: string;
	readonly remote: boolean;
	readonly state: SampleEnvironmentState;
}

const LOCAL = 'sample-local';
const DEVBOX1 = 'sample-devbox1';
const DEVBOX2 = 'sample-devbox2';
const CLOUD = 'sample-cloud';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface ISampleRun {
	readonly ago: number;
	readonly took?: number;
	readonly failed?: string;
}

interface ISampleAutomation {
	readonly id: string;
	readonly name: string;
	readonly prompt: string;
	readonly provider: string;
	readonly harness: string;
	readonly folder: string;
	readonly schedule: Partial<IAutomationSchedule> & Pick<IAutomationSchedule, 'interval'>;
	readonly enabled?: boolean;
	readonly repository?: boolean;
	readonly runs: readonly ISampleRun[];
	readonly result?: IAutomationSampleResult;
}

const link = (title: string, url: string) => ({ title, url: URI.parse(url) });

const SAMPLES: readonly ISampleAutomation[] = [
	{
		id: 'sample-deps', name: 'Weekly dependency check', provider: LOCAL, harness: 'copilotcli', folder: 'contoso-coffee',
		prompt: 'Check package.json for outdated dependencies, update the safe ones, run the tests and summarize what changed.',
		schedule: { interval: 'weekly', scheduleDay: 1, scheduleHour: 8, scheduleMinute: 30 },
		runs: [{ ago: 3 * DAY, took: 4 * MINUTE }, { ago: 10 * DAY, took: 3 * MINUTE }],
		result: { summary: 'Updated 3 dev dependencies. Tests pass.', files: { count: 3, additions: 18, deletions: 7 } },
	},
	{
		id: 'sample-flaky', name: 'Find flaky tests', provider: LOCAL, harness: 'claude', folder: 'contoso-coffee',
		prompt: 'Run the test suite three times, list the tests that fail only sometimes, and explain the likely cause of each.',
		schedule: { interval: 'weekdays', scheduleHour: 7, scheduleMinute: 0 },
		runs: [{ ago: 5 * HOUR, took: 10 * MINUTE, failed: 'The test runner timed out after 10 minutes.' }, { ago: 29 * HOUR, took: 6 * MINUTE }],
	},
	{
		id: 'sample-docs-preview', name: 'Preview the docs site', provider: LOCAL, harness: 'codex', folder: 'contoso-docs',
		prompt: 'Build the docs site, start a local preview and check every page for broken layouts.',
		schedule: { interval: 'daily', scheduleHour: 18, scheduleMinute: 0 },
		runs: [{ ago: 20 * HOUR, took: 2 * MINUTE }, { ago: 44 * HOUR, took: 2 * MINUTE }],
		result: { summary: 'Built the docs and started a local preview. No broken layouts.', preview: link('Docs preview', 'http://localhost:4321') },
	},
	{
		id: 'sample-links', name: 'Weekly docs link check', provider: LOCAL, harness: 'claude', folder: 'contoso-docs', enabled: false,
		prompt: 'Check every link in the docs and list the ones that are broken.',
		schedule: { interval: 'weekly', scheduleDay: 5, scheduleHour: 16, scheduleMinute: 0 },
		runs: [{ ago: 9 * DAY, took: 3 * MINUTE }],
		result: { outcome: 'nothingToDo', summary: 'All 214 links work.' },
	},
	{
		id: 'sample-standup', name: 'Prepare my standup notes', provider: LOCAL, harness: 'copilotcli', folder: 'contoso-coffee',
		prompt: [
			'Every weekday morning, get me ready for standup.',
			'Look at the pull requests I opened, reviewed or was asked to review since yesterday, and the issues assigned to me that changed.',
			'For each one, write a one-line status: what moved, what is blocked and who I am waiting on.',
			'Then check the failing CI runs on my branches and say whether each failure is mine, flaky or already being fixed by someone else.',
			'List anything due this week from the current milestone.',
			'Keep it to ten bullets or fewer, put blockers first, and link every item.',
			'Don\'t post anything. Save the notes as standup.md in the workspace so I can read them before the call.',
		].join(' '),
		schedule: { interval: 'weekdays', scheduleHour: 8, scheduleMinute: 0 },
		runs: [{ ago: 5 * HOUR + 40 * MINUTE, took: 3 * MINUTE }, { ago: DAY + 5 * HOUR + 40 * MINUTE, took: 4 * MINUTE }],
		result: { summary: 'Wrote 8 standup items with 2 blockers first.', files: { count: 1, additions: 14, deletions: 0 } },
	},
	{
		id: 'sample-release-notes', name: 'Release notes digest', provider: DEVBOX1, harness: 'copilotcli', folder: 'contoso-coffee',
		prompt: 'Read the pull requests merged since the last release and draft release notes as a pull request.',
		schedule: { interval: 'weekdays', scheduleHour: 9, scheduleMinute: 0 },
		runs: [{ ago: 70 * MINUTE, took: 5 * MINUTE }, { ago: DAY + 70 * MINUTE, took: 4 * MINUTE }, { ago: 2 * DAY + 70 * MINUTE, took: 6 * MINUTE }],
		result: { summary: 'Drafted release notes from 12 merged pull requests.', pullRequest: link('Release notes for 2.4', 'https://github.com/contoso/coffee/pull/482'), files: { count: 1, additions: 24, deletions: 0 } },
	},
	{
		id: 'sample-triage', name: 'Triage new issues', provider: DEVBOX1, harness: 'claude', folder: 'contoso-coffee',
		prompt: 'Label new issues, ask for missing repro steps, and flag anything that needs a decision.',
		schedule: { interval: 'cron', cronExpression: '0 */2 * * *', cronTimeZone: 'America/Los_Angeles' },
		runs: [{ ago: 40 * MINUTE, took: 3 * MINUTE }, { ago: 160 * MINUTE, took: 2 * MINUTE }],
		result: { summary: 'Labeled 6 new issues and asked for repro steps on 2.', issue: link('#1290 Checkout fails on Safari', 'https://github.com/contoso/coffee/issues/1290') },
	},
	{
		id: 'sample-smoke', name: 'Nightly API smoke test', provider: DEVBOX1, harness: 'codex', folder: 'contoso-api',
		prompt: 'Start the API locally, call every endpoint in smoke.http and report failures.',
		schedule: { interval: 'cron', cronExpression: '0 2 * * 1-5', cronTimeZone: 'America/Los_Angeles' },
		runs: [{ ago: 11 * HOUR, took: 2 * MINUTE, failed: 'localhost:8080 refused the connection, so the API server never started.' }, { ago: 35 * HOUR, took: 4 * MINUTE }],
	},
	{
		id: 'sample-benchmark', name: 'Benchmark nightly build', provider: DEVBOX2, harness: 'copilotcli', folder: 'contoso-api',
		prompt: 'Run the benchmark suite against the nightly build and compare it with yesterday.',
		schedule: { interval: 'daily', scheduleHour: 1, scheduleMinute: 0 },
		runs: [{ ago: 12 * HOUR, took: 18 * MINUTE }, { ago: 36 * HOUR, took: 17 * MINUTE }],
		result: { summary: 'p95 latency dropped 4% since yesterday.', files: { count: 1, additions: 9, deletions: 2 } },
	},
	{
		id: 'sample-branches', name: 'Clean up stale branches', provider: DEVBOX2, harness: 'codex', folder: 'contoso-coffee',
		prompt: 'List branches with no commits in 30 days whose pull requests are closed, and delete them.',
		schedule: { interval: 'weekly', scheduleDay: 0, scheduleHour: 20, scheduleMinute: 0 },
		runs: [{ ago: 4 * DAY, took: MINUTE }],
		result: { outcome: 'nothingToDo', summary: 'No stale branches this week.' },
	},
	{
		id: 'sample-merged-prs', name: 'Summarize merged pull requests', provider: CLOUD, harness: 'copilot-cloud-agent', folder: 'contoso/coffee',
		prompt: 'Summarize this week\'s merged pull requests as a short post for the team.',
		schedule: { interval: 'weekly', scheduleDay: 5, scheduleHour: 17, scheduleMinute: 0 },
		runs: [{ ago: 2 * DAY, took: 6 * MINUTE }, { ago: 9 * DAY, took: 5 * MINUTE }],
		result: { summary: 'Summarized 9 merged pull requests into a weekly post.' },
	},
	{
		id: 'sample-label-prs', name: 'Label pull requests', provider: CLOUD, harness: 'copilot-cloud-agent', folder: 'contoso/coffee', repository: true,
		prompt: 'Label each new pull request by area and size.',
		schedule: { interval: 'hourly', scheduleMinute: 15 },
		runs: [{ ago: 25 * MINUTE, took: MINUTE }, { ago: 85 * MINUTE, took: MINUTE }],
		result: { summary: 'Labeled 3 pull requests.' },
	},
];

const ENVIRONMENTS: readonly Omit<ISampleEnvironment, 'state'>[] = [
	{ id: LOCAL, label: 'This Computer', remote: false },
	{ id: DEVBOX1, label: 'DevBox1 (Blue)', remote: true },
	{ id: DEVBOX2, label: 'DevBox2 (Green)', remote: true },
	{ id: CLOUD, label: 'Cloud', remote: false },
];

function folderUri(sample: ISampleAutomation): URI {
	return sample.provider === CLOUD
		? URI.from({ scheme: 'github-remote-file', authority: 'github', path: `/${sample.folder}/HEAD` })
		: URI.file(`/Users/sample/Code/${sample.folder}`);
}

function runResource(sample: ISampleAutomation, index: number): URI {
	const repository = sample.provider === CLOUD ? sample.folder : `contoso/${sample.folder.replace(/^contoso-/, '')}`;
	return URI.parse(`https://github.com/${repository}/actions/runs/${4_100_000 + SAMPLES.indexOf(sample) * 100 + index}`);
}

/** An in-memory automations catalogue for demos: runs finish on their own and connecting a dev box takes a moment. */
export class SampleAutomationService extends Disposable implements IAutomationService {
	declare readonly _serviceBrand: undefined;

	private readonly states = observableValue<ReadonlyMap<string, SampleEnvironmentState>>(this, new Map(ENVIRONMENTS.map(environment => [environment.id, environment.id === DEVBOX2 ? 'disconnected' : 'connected'])));
	private readonly allAutomations = observableValue<readonly IAutomationDescriptor[]>(this, []);
	private readonly allRuns = observableValue<readonly IAutomationRun[]>(this, []);
	private runCount = 0;

	readonly results: ReadonlyMap<string, IAutomationSampleResult> = new Map(SAMPLES.filter(sample => sample.result).map(sample => [sample.name.toLocaleLowerCase(), sample.result!]));
	readonly environments: IObservable<readonly ISampleEnvironment[]> = derived(this, reader => {
		const states = this.states.read(reader);
		return ENVIRONMENTS.map(environment => ({ ...environment, state: states.get(environment.id) ?? 'disconnected' }));
	});
	readonly catalogueState = constObservable<AutomationCatalogueState>('ready');
	readonly historyState: IObservable<AutomationCatalogueState> = derived(this, reader => [...this.states.read(reader).values()].every(state => state === 'connected') ? 'ready' : 'unavailable');
	readonly isRefreshing = observableValue(this, false);
	readonly automations: IObservable<readonly IAutomationDescriptor[]> = derived(this, reader => {
		const states = this.states.read(reader);
		return this.allAutomations.read(reader).filter(automation => states.get(automation.target.providerId ?? '') === 'connected');
	});
	readonly runs: IObservable<readonly IAutomationRun[]> = derived(this, reader => {
		const visible = new Set(this.automations.read(reader).map(automation => automation.id));
		return this.allRuns.read(reader).filter(run => visible.has(run.automationId));
	});
	readonly availableProviders: IObservable<readonly IAutomationProviderDescriptor[]> = derived(this, reader => this.environments.read(reader)
		.filter(environment => environment.state === 'connected').map(({ id, label }) => ({ id, label })));
	readonly unavailableProviders: IObservable<readonly IAutomationProviderDescriptor[]> = derived(this, reader => this.environments.read(reader)
		.filter(environment => environment.state !== 'connected')
		.map(({ id, label, state }) => ({ id, label, unavailableReasonCode: state === 'connecting' ? 'initializing' : 'disconnected' })));

	private readonly cloudConfiguration: IAutomationProviderConfiguration = {
		sessionTypes: ['copilot-cloud-agent'],
		description: 'Runs on GitHub, even when VS Code is closed.',
		timeZone: 'UTC',
		targetChangeDisabledReason: 'Certain settings cannot be changed for an existing cloud automation. Duplicate this automation to change those settings.',
		tools: constObservable({ kind: 'ready', groups: [] }),
		loadTools: () => { },
		pickWorkspace: async () => undefined,
		getWorkspaceTarget: workspace => constObservable({ workspace, repositoryLabel: 'contoso/coffee', isRepository: true }),
	};

	constructor() {
		super();
		const now = Date.now();
		const automations: IAutomationDescriptor[] = [];
		const runs: IAutomationRun[] = [];
		for (const sample of SAMPLES) {
			const created = new Date(now - 30 * DAY).toISOString();
			const latest = sample.runs[0] ? new Date(now - sample.runs[0].ago).toISOString() : undefined;
			automations.push({
				id: sample.id,
				name: sample.name,
				prompt: sample.prompt,
				schedule: { scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0, ...sample.schedule },
				target: { kind: 'workspace', folderUri: folderUri(sample), providerId: sample.provider, sessionTypeId: sample.harness, isolation: { kind: 'default' } },
				...(sample.provider === CLOUD ? { targetDisplay: { label: sample.folder, icon: Codicon.repo } } : {}),
				...(sample.repository ? { ownership: 'repository' as const, isCreatedByCurrentUser: true } : {}),
				createdAt: created,
				updatedAt: created,
				enabled: sample.enabled ?? true,
				...(latest ? { lastRunAt: latest } : {}),
			});
			sample.runs.forEach((run, index) => {
				const startedAt = now - run.ago;
				runs.push({
					id: `${sample.id}-run-${index}`,
					automationId: sample.id,
					status: run.failed ? 'failed' : 'completed',
					trigger: 'schedule',
					startedAt: new Date(startedAt).toISOString(),
					completedAt: new Date(startedAt + (run.took ?? MINUTE)).toISOString(),
					externalResource: runResource(sample, index),
					...(run.failed ? { errorMessage: run.failed, statusDescription: run.failed } : {}),
				});
			});
		}
		this.allAutomations.set(automations, undefined);
		this.allRuns.set(runs, undefined);
	}

	/** Connects a sample dev box after a short wait, so its automations appear the way a real reconnect would. */
	async connect(id: string): Promise<void> {
		if (this.states.get().get(id) !== 'disconnected') {
			return;
		}
		this.setState(id, 'connecting');
		await new Promise(resolve => setTimeout(resolve, 1500));
		if (!this._store.isDisposed) {
			this.setState(id, 'connected');
		}
	}

	private setState(id: string, state: SampleEnvironmentState): void {
		const states = new Map(this.states.get());
		states.set(id, state);
		this.states.set(states, undefined);
	}

	async refresh(): Promise<void> {
		this.isRefreshing.set(true, undefined);
		await new Promise(resolve => setTimeout(resolve, 600));
		this.isRefreshing.set(false, undefined);
	}

	getAutomation(id: string): IAutomationDescriptor | undefined {
		return this.allAutomations.get().find(automation => automation.id === id);
	}

	runsFor(automationId: string): IObservable<readonly IAutomationRun[]> {
		return derived(this, reader => this.runs.read(reader).filter(run => run.automationId === automationId));
	}

	async createAutomation(options: ICreateAutomationOptions): Promise<IAutomationDescriptor> {
		const now = new Date().toISOString();
		const automation: IAutomationDescriptor = {
			id: `sample-created-${++this.runCount}`, name: options.name, prompt: options.prompt, schedule: options.schedule, target: options.target,
			createdAt: now, updatedAt: now, enabled: options.enabled ?? true,
		};
		this.allAutomations.set([...this.allAutomations.get(), automation], undefined);
		return automation;
	}

	async updateAutomation(id: string, patch: IUpdateAutomationOptions): Promise<IAutomationDescriptor> {
		const current = this.getAutomation(id);
		if (!current) {
			throw new Error('This sample automation no longer exists.');
		}
		const updated: IAutomationDescriptor = {
			...current,
			...(patch.name !== undefined ? { name: patch.name } : {}),
			...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
			...(patch.schedule !== undefined ? { schedule: patch.schedule } : {}),
			...(patch.target !== undefined ? { target: patch.target } : {}),
			...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
			updatedAt: new Date().toISOString(),
		};
		this.allAutomations.set(this.allAutomations.get().map(automation => automation.id === id ? updated : automation), undefined);
		return updated;
	}

	async updateAutomationIfUnchanged(id: string, patch: IUpdateAutomationOptions): Promise<IGuardedAutomationUpdateResult> {
		return { kind: 'updated', automation: await this.updateAutomation(id, patch) };
	}

	async deleteAutomation(id: string): Promise<void> {
		this.allAutomations.set(this.allAutomations.get().filter(automation => automation.id !== id), undefined);
		this.allRuns.set(this.allRuns.get().filter(run => run.automationId !== id), undefined);
	}

	/** Starts a run that finishes on its own a few seconds later. Sample runs always succeed when run by hand. */
	async runAutomation(automationId: string): Promise<IAutomationRunRequestResult> {
		const sample = SAMPLES.find(candidate => candidate.id === automationId);
		const startedAt = new Date().toISOString();
		const run: IAutomationRun = {
			id: `${automationId}-manual-${++this.runCount}`, automationId, status: 'running', trigger: 'manual', startedAt,
			externalResource: sample ? runResource(sample, 100 + this.runCount) : undefined,
		};
		this.allRuns.set([run, ...this.allRuns.get()], undefined);
		const whenCompleted = new Promise<void>(resolve => setTimeout(() => {
			if (!this._store.isDisposed) {
				const completedAt = new Date().toISOString();
				this.allRuns.set(this.allRuns.get().map(candidate => candidate.id === run.id ? { ...candidate, status: 'completed', completedAt } : candidate), undefined);
				this.allAutomations.set(this.allAutomations.get().map(automation => automation.id === automationId ? { ...automation, lastRunAt: startedAt } : automation), undefined);
			}
			resolve();
		}, 5000));
		return { kind: 'dispatched', run, whenCompleted };
	}

	getActiveRunFor(automationId: string): IAutomationRun | undefined {
		return this.allRuns.get().find(run => run.automationId === automationId && (run.status === 'running' || run.status === 'pending'));
	}

	canRunAutomation(automationId: string): boolean {
		return !!this.automations.get().find(automation => automation.id === automationId) && !this.getActiveRunFor(automationId);
	}

	canUpdateAutomation(automationId: string): boolean {
		return !!this.automations.get().find(automation => automation.id === automationId);
	}

	canDeleteAutomation(automationId: string): boolean {
		return this.canUpdateAutomation(automationId);
	}

	canCreateAutomation(): boolean {
		return true;
	}

	getProviderConfiguration(providerId: string | undefined): IAutomationProviderConfiguration | undefined {
		return providerId === CLOUD ? this.cloudConfiguration : undefined;
	}
}

/**
 * Prototype only: the automation form checks that a target's host can start sessions in its workspace, and reads the
 * model and mode pickers from a draft session on that host. The sample hosts don't exist, so this answers yes for them
 * and drafts on this computer's agent host instead, which lets sample automations be edited and saved. A new one can
 * be created on the sample This Computer, which offers this computer's session types. Everything else goes to the
 * real service.
 */
export function createSampleSessionsManagementService(service: ISessionsManagementService): ISessionsManagementService {
	const isSample = (options: ICreateNewSessionOptions | undefined) => !!options?.providerId?.startsWith('sample-');
	const withSampleTypes = (types: IProviderSessionType[]) => [...types, ...types.filter(type => type.providerId === LOCAL_AGENT_HOST_PROVIDER_ID).map(type => ({ ...type, providerId: LOCAL }))];
	return new Proxy(service, {
		get(target, property) {
			if (property === 'isNewSessionTargetAvailable') {
				return (folderUri: URI, options?: ICreateNewSessionOptions) => isSample(options) || target.isNewSessionTargetAvailable(folderUri, options);
			}
			if (property === 'isQuickChatTargetAvailable') {
				return (options?: ICreateNewSessionOptions) => isSample(options) || target.isQuickChatTargetAvailable(options);
			}
			if (property === 'getSessionTypesForFolder') {
				return (folderUri: URI) => withSampleTypes(target.getSessionTypesForFolder(folderUri));
			}
			if (property === 'getQuickChatSessionTypes') {
				return () => withSampleTypes(target.getQuickChatSessionTypes());
			}
			if (property === 'createAutomationSession') {
				return (folderUri: URI, options?: ICreateNewSessionOptions) => target.createAutomationSession(
					isSample(options) ? URI.file(`/tmp/automations-sample/${folderUri.path.split('/').filter(Boolean).pop() ?? 'workspace'}`) : folderUri,
					isSample(options) ? { ...options, providerId: LOCAL_AGENT_HOST_PROVIDER_ID, sessionTypeId: undefined } : options);
			}
			if (property === 'createAutomationQuickChat') {
				return (options?: ICreateNewSessionOptions) => target.createAutomationQuickChat(isSample(options) ? { ...options, providerId: LOCAL_AGENT_HOST_PROVIDER_ID, sessionTypeId: undefined } : options);
			}
			const value = Reflect.get(target, property, target);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}
