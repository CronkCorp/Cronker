import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  api,
  type Agent,
  type AgentToken,
  type Machine,
  type ProjectSummary,
  type Runner,
  type StartedSetup,
  type TranscriptHook,
  type Trigger,
  type WorkspaceSummary,
} from "./api.js";
import { costsText } from "./costs.js";
import { field, useSave, useSubmit } from "./forms.js";
import { usePlace } from "./frame.js";
import { useLatest, useRunnerEvents } from "./live.js";
import { Actions, Banner, Button, Check, clockTime, CopyButton, dayShown, EmptyState, Field, FormError, PageHead, Panel, RelativeTime, RunnersLiveIndicator, Saved, ShownOnce } from "./ui/controls.js";
import { ConfirmDialog, Dialog, DialogActions, DialogClose, Menu, MenuItem } from "./ui/overlays.js";
import { Chip, ModelLabel } from "./ui/labels.js";

/**
 * The User's own Runners: ways for Cronk to start their Agents' Runs with their own credentials.
 * A subscription Runner fires one claude.ai scheduled task per model label, optionally per Project.
 * Each card's count of running Runs and its pause stay current from the User's Runners stream, and a removed
 * Runner's card drops out of every open Runners page. A subscription Runner's card also says how to install the
 * Transcript hook, and makes its token for each Agent pointed at the Runner. A local Runner's card lists the Machines
 * serving it, says since when it is offline while none is connected, and names a Machine whose daemon is too old.
 */
export function RunnersScreen({ workspaces }: { workspaces: WorkspaceSummary[] }) {
  usePlace("runners");
  const [runners, setRunners] = useState<Runner[] | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [hook, setHook] = useState<TranscriptHook | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const latest = useLatest();
  const latestMachines = useLatest();
  const refresh = useCallback(() => {
    latest(api.runners(), setRunners, (e) => setError(e.message));
    latestMachines(api.machines(), setMachines, (e) => setError(e.message));
  }, [latest, latestMachines]);
  useEffect(refresh, [refresh]);
  // A Run starting or ending on a Runner, its queue pausing or resuming, or a Machine serving it connecting or going,
  // changes its card; so may events missed while away.
  useRunnerEvents(refresh);
  useEffect(() => {
    Promise.all(workspaces.map((w) => api.projects(w.id))).then(
      (lists) => setProjects(lists.flat()),
      (e: Error) => setError(e.message),
    );
  }, [workspaces]);
  useEffect(() => {
    Promise.all(workspaces.map((w) => api.agents(w.id))).then(
      (lists) => setAgents(lists.flat()),
      (e: Error) => setError(e.message),
    );
  }, [workspaces]);
  useEffect(() => {
    api.transcriptHook().then(setHook, (e: Error) => setError(e.message));
  }, []);
  const replace = (updated: Runner) =>
    setRunners((all) => all?.map((r) => (r.id === updated.id ? updated : r)) ?? null);
  const drop = (removed: Runner) => setRunners((all) => all?.filter((r) => r.id !== removed.id) ?? null);

  const [kind, setKind] = useState<"subscription" | "managed_agents" | "local">("subscription");
  const create = useSubmit(async (form, element) => {
    await api.createRunner(
      kind === "managed_agents"
        ? { name: field(form, "name"), kind, apiKey: field(form, "apiKey") }
        : { name: field(form, "name"), kind },
    );
    element.reset();
    setKind("subscription");
    refresh();
  });

  return (
    <div className="page page-settings">
      <PageHead crumbs={[{ label: "Yours" }]} title="Runners" switcher={<RunnersLiveIndicator />} />
      <p className="muted">
        A Runner is how Cronk starts Runs of your Agents, spending your own credentials. A subscription Runner fires
        Claude Code on the web scheduled tasks: in claude.ai, create one task per model (for example triage on Haiku,
        implement on Opus) with an API trigger, and its prompt telling Claude to follow the instructions in the fire
        payload. Then save each task's trigger id and token here, and point your Agents at the Runner.
        A Managed Agents Runner spends your Claude API credits instead: paste an Anthropic API key, and Cronk creates
        the agent and cloud environment its Runs use in your Anthropic workspace. A local Runner runs Runs on your own
        computer, a Machine you pair with Cronk through the <code>cronk-runner</code> daemon, so it also takes
        Tickets labelled <code>local-only</code>.
      </p>
      <FormError error={error} />
      {runners === null ? (
        <p className="muted">Loading…</p>
      ) : runners.length === 0 ? (
        <EmptyState title="No Runners yet.">Set one up below, then point your Agents at it from their pages.</EmptyState>
      ) : (
        runners.map((runner) => (
          <RunnerSettings
            key={runner.id}
            runner={runner}
            projects={projects}
            workspaces={workspaces}
            agents={agents.filter((a) => a.runnerId === runner.id)}
            machines={(machines ?? []).filter((m) => m.runners.some((r) => r.id === runner.id))}
            hook={hook}
            onChanged={replace}
            onRemoved={drop}
          />
        ))
      )}
      <Panel title="Set up a Runner" id="new-runner">
        <form onSubmit={create.onSubmit}>
          <div className="form-row">
            <Field label="Runner name">
              <input
                name="name"
                required
                autoComplete="off"
                placeholder={kind === "managed_agents" ? "Claude API" : kind === "local" ? "My laptop" : "Claude Max"}
              />
            </Field>
            <Field label="Kind">
              <select name="kind" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="subscription">Subscription (Claude Code on the web)</option>
                <option value="managed_agents">Managed Agents (Claude API)</option>
                <option value="local">Local (your own Machine)</option>
              </select>
            </Field>
          </div>
          {kind === "managed_agents" && (
            <Field
              label="Anthropic API key"
              hint="Stored encrypted and never shown again. Cronk checks it with Anthropic as it sets the Runner up."
            >
              <input name="apiKey" type="password" required autoComplete="off" className="mono" placeholder="sk-ant-api03-…" />
            </Field>
          )}
          <FormError error={create.error} />
          <Actions>
            <Button type="submit" variant="primary" disabled={create.busy}>
              {kind === "managed_agents"
                ? "Set up a Managed Agents Runner"
                : kind === "local"
                  ? "Set up a local Runner"
                  : "Set up a subscription Runner"}
            </Button>
          </Actions>
        </form>
      </Panel>
      <Machines localRunners={(runners ?? []).filter((r) => r.kind === "local")} machines={machines} onChanged={refresh} />
    </div>
  );
}

function RunnerSettings({
  runner,
  projects,
  workspaces,
  agents: agentsOnIt,
  machines,
  hook,
  onChanged,
  onRemoved,
}: {
  runner: Runner;
  projects: ProjectSummary[];
  workspaces: WorkspaceSummary[];
  /** The Agents pointed at it, as the page loaded them. */
  agents: Agent[];
  /** The Machines serving it, for a `local` Runner. */
  machines: Machine[];
  hook: TranscriptHook | null;
  onChanged: (runner: Runner) => void;
  onRemoved: (runner: Runner) => void;
}) {
  const [removingTrigger, setRemovingTrigger] = useState<Trigger | null>(null);
  const [settingUp, setSettingUp] = useState(false);
  const [removing, setRemoving] = useState(false);
  // The Agents pointed at it, loaded as removing it asks first, so the dialog names them as they stand.
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  useEffect(() => {
    if (!removing) return setAgents(null);
    let current = true;
    setAgentsError(null);
    Promise.all(workspaces.map((w) => api.agents(w.id))).then(
      (lists) => current && setAgents(lists.flat().filter((a) => a.runnerId === runner.id)),
      (e: Error) => current && setAgentsError(e.message),
    );
    return () => {
      current = false;
    };
  }, [removing, workspaces, runner.id]);
  const [limitSaved, setLimitSaved] = useState(false);
  const limit = useSubmit(async (form) => {
    setLimitSaved(false);
    onChanged(await api.setRunnerLimit(runner.id, Number(field(form, "limit"))));
    setLimitSaved(true);
  });
  const [budgetSaved, setBudgetSaved] = useState(false);
  const budget = useSubmit(async (form) => {
    setBudgetSaved(false);
    // Typed in dollars, sent in cents; an empty field is no budget.
    const dollars = field(form, "budgetPerRun").trim();
    const amount = dollars === "" ? null : Math.round(Number(dollars) * 100);
    onChanged(await api.setBudgetPerRun(runner.id, amount === null ? null : { amount, currency: "USD" }));
    setBudgetSaved(true);
  });
  const save = useSubmit(async (form, element) => {
    const projectId = field(form, "projectId");
    const token = field(form, "token");
    onChanged(
      await api.saveTrigger(runner.id, {
        model: field(form, "model"),
        projectId: projectId || null,
        triggerId: field(form, "triggerId"),
        // Without a token, the trigger waits for one.
        token: token.trim() ? token : undefined,
      }),
    );
    element.reset();
  });
  const projectName = (id: string | null) =>
    id === null ? "All Projects" : (projects.find((p) => p.id === id)?.name ?? "A Project you no longer see");
  const pausedUntil = runner.pausedUntil ? new Date(runner.pausedUntil) : null;
  const tryNow = useSave();
  const offlineSince = runner.offlineSince ? new Date(runner.offlineSince) : null;

  return (
    <section aria-label={runner.name} className="panel runner-card">
      <header className="runner-card-head">
        <h2>{runner.name}</h2>
        <Chip>
          <span className="mono">{runner.kind}</span>
        </Chip>
        {runner.cloud && <Chip>cloud</Chip>}
        <span className="runner-usage">
          <strong>{runner.running}</strong> of <strong>{runner.limit}</strong> <span className="muted">running</span>
        </span>
        {(runner.kind === "managed_agents" || runner.costThisMonth.length > 0) && (
          <span className="runner-cost" title="What its Runs that ended this calendar month (UTC) cost, at Anthropic's list prices">
            <strong>{runner.costThisMonth.length > 0 ? costsText(runner.costThisMonth) : "$0.00"}</strong>{" "}
            <span className="muted">this month</span>
          </span>
        )}
        <Menu label={`More for ${runner.name}`}>
          <MenuItem tone="danger" onSelect={() => setRemoving(true)}>
            Remove…
          </MenuItem>
        </Menu>
      </header>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${runner.name}?`}
        confirm="Remove"
        onConfirm={async () => {
          await api.removeRunner(runner.id);
          onRemoved(runner);
        }}
      >
        {agentsError ?? (agents === null ? "Finding the Agents that use it…" : agentsLeft(agents))}{" "}
        {triggersGoing(runner.triggers)}
        {runner.kind === "managed_agents" && runner.running > 0 && " Its running Runs stop, and their sessions are archived."}
        {runner.kind === "local" && " Its running Runs stop, and the Machines serving it no longer serve it."}
      </ConfirmDialog>
      {pausedUntil && (
        <Banner tone="warn" label="Paused">
          <p role="status">
            Rate limited: its queue is paused until{" "}
            <time dateTime={pausedUntil.toISOString()} title={pausedUntil.toLocaleString()}>
              {dayShown(pausedUntil, new Date())} {clockTime(pausedUntil)}
            </time>
            . Tickets waiting for it start once it resumes.
          </p>
          <Actions>
            <Button
              disabled={tryNow.busy}
              onClick={() => tryNow.save(async () => onChanged(await api.tryRunnerNow(runner.id)))}
            >
              {tryNow.busy ? "Trying…" : "Try now"}
            </Button>
            {/* Resumed, the banner goes; still limited, it stays with the new time. */}
            <Saved shown={tryNow.saved}>Still rate limited.</Saved>
          </Actions>
          <FormError error={tryNow.error} />
        </Banner>
      )}
      {offlineSince && (
        <Banner tone="warn" label="Offline">
          <p role="status">
            Offline since{" "}
            <time dateTime={offlineSince.toISOString()} title={offlineSince.toLocaleString()}>
              {dayShown(offlineSince, new Date())} {clockTime(offlineSince)}
            </time>
            : no Machine serving it is connected. Tickets waiting for it start once one runs <code>cronk-runner run</code>.
          </p>
        </Banner>
      )}
      {machines
        .filter((m) => m.upgradeTo)
        .map((m) => (
          <Banner key={m.id} tone="warn" label="Daemon too old">
            <p>
              {m.name} runs <code>cronk-runner</code> {m.daemonVersion}, older than this Cronk works with: upgrade it to{" "}
              {m.upgradeTo} or later. Cronk refuses it until then.
            </p>
          </Banner>
        ))}
      {runner.kind === "local" && (
        <p className="small runner-machines">
          {machines.length === 0 ? (
            <span className="muted">No Machine serves it yet: pair one below.</span>
          ) : (
            <>
              <span className="muted">Served by</span>{" "}
              {machines.map((m, i) => (
                <span key={m.id}>
                  {i > 0 && ", "}
                  {m.name} <span className="muted">({m.connected ? "connected" : "offline"})</span>
                </span>
              ))}
            </>
          )}
        </p>
      )}
      <form onSubmit={limit.onSubmit} className="form-row runner-limit">
        <Field label="Runs at once">
          <input name="limit" type="number" min={1} max={100} required defaultValue={runner.limit} />
        </Field>
        <Button type="submit" disabled={limit.busy}>
          Save limit
        </Button>
        <Saved shown={limitSaved} />
        <FormError error={limit.error} />
      </form>
      {runner.kind === "local" && <MachineModelMappings runner={runner} machines={machines} onChanged={onChanged} />}
      {runner.kind === "local" && <AllowedTools runner={runner} onChanged={onChanged} />}
      {runner.kind === "local" && <AllowedDirectories runner={runner} onChanged={onChanged} />}
      {runner.kind === "subscription" && (
        <div className="runner-triggers">
          <h3>Triggers</h3>
          {runner.triggers.length === 0 ? (
            <p className="muted small">
              No triggers yet: Runs on this Runner can't start until one is saved for their Step's model.
            </p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Project</th>
                  <th>Trigger</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {runner.triggers.map((trigger) => (
                  <tr key={trigger.id}>
                    <td>
                      <ModelLabel model={trigger.model} />
                    </td>
                    <td>{projectName(trigger.projectId)}</td>
                    <td>
                      <div className="runner-trigger-id">
                        <code>{trigger.triggerId}</code>
                        {trigger.waitingForToken && <Chip tone="warn">waiting for token</Chip>}
                      </div>
                    </td>
                    <td className="cell-actions">
                      <div>
                        <Button variant="ghost" size="small" onClick={() => setRemovingTrigger(trigger)}>
                          Remove
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {runner.triggers.some((t) => t.waitingForToken) && (
            <div role="group" aria-label="Waiting for tokens" className="runner-waiting">
              <p className="muted small">
                For each trigger waiting for its token, open its routine in claude.ai, generate an API token there and
                paste it here. Generating a new token revokes the routine's previous one, so do it once per routine.
              </p>
              {runner.triggers
                .filter((t) => t.waitingForToken)
                .map((trigger) => (
                  <TokenPaste
                    key={trigger.id}
                    runner={runner}
                    trigger={trigger}
                    project={projectName(trigger.projectId)}
                    onChanged={onChanged}
                  />
                ))}
            </div>
          )}
          <div className="runner-setup">
            <span className="muted small">
              Or have your own Claude Code create a Project's routines, one per model label its board uses.
            </span>
            <Button onClick={() => setSettingUp(true)}>Set up with Claude Code</Button>
          </div>
          <RunnerSetupDialog
            open={settingUp}
            onOpenChange={setSettingUp}
            runner={runner}
            projects={projects}
            agents={agentsOnIt}
          />
          <form onSubmit={save.onSubmit} aria-label="Save a trigger" className="runner-trigger-form">
            <div className="form-row">
              <Field label="Model">
                <input name="model" required autoComplete="off" placeholder="haiku" className="mono" />
              </Field>
              <Field label="For">
                <select name="projectId" defaultValue="">
                  <option value="">All Projects</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} only
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="form-row">
              <Field label="Trigger id">
                <input name="triggerId" required autoComplete="off" placeholder="trig_01ABC…" className="mono" />
              </Field>
              <Field label="Trigger token">
                <input name="token" type="password" autoComplete="off" placeholder="Optional" />
              </Field>
            </div>
            <p className="field-hint">
              The token is stored encrypted and never shown again. Without one, a new trigger waits for its token, which
              you paste here later. Saving a model again replaces its trigger, keeping its token if the trigger id is the
              same.
            </p>
            <FormError error={save.error} />
            <Actions>
              <Button type="submit" variant="primary" disabled={save.busy}>
                Save trigger
              </Button>
            </Actions>
          </form>
          <ConfirmDialog
            open={removingTrigger !== null}
            onOpenChange={(open) => !open && setRemovingTrigger(null)}
            title={
              removingTrigger?.projectId
                ? `Remove the ${removingTrigger.model} trigger for ${projectName(removingTrigger.projectId)}?`
                : `Remove the ${removingTrigger?.model ?? ""} trigger?`
            }
            confirm="Remove"
            onConfirm={async () => {
              if (removingTrigger) onChanged(await api.removeTrigger(runner.id, removingTrigger.id));
            }}
          >
            Its token is gone for good: saving this model again takes the token from claude.ai. Runs needing it can't
            start until then.
          </ConfirmDialog>
        </div>
      )}
      {runner.kind === "subscription" && hook && <TranscriptHookSetup hook={hook} agents={agentsOnIt} />}
      {runner.managedAgents && (
        <div className="runner-managed" role="group" aria-label="Managed Agents">
          <h3>Managed Agents</h3>
          <p className="muted small">
            Each Run is a session of this agent in your Anthropic workspace, on its Step's model, with the Brief as its
            first message and a fresh token for Cronk in a vault of its own, revoked when the Run ends. Ended sessions
            are archived, never deleted, so each Run's Console link keeps working. Cronk reads running sessions every few
            minutes to learn of those that stopped without finishing; a webhook tells it at once.
          </p>
          <dl className="runner-managed-ids">
            <dt>Agent</dt>
            <dd>
              <code>{runner.managedAgents.agentId}</code>
            </dd>
            <dt>Environment</dt>
            <dd>
              <code>{runner.managedAgents.environmentId}</code>
            </dd>
          </dl>
          <form onSubmit={budget.onSubmit} className="form-row runner-budget">
            <Field label="Budget per Run (USD)">
              <input
                name="budgetPerRun"
                type="number"
                min={0.01}
                step={0.01}
                placeholder="No budget"
                defaultValue={runner.budgetPerRun ? (runner.budgetPerRun.amount / 100).toFixed(2) : ""}
              />
            </Field>
            <Button type="submit" disabled={budget.busy}>
              Save budget
            </Button>
            <Saved shown={budgetSaved} />
            <FormError error={budget.error} />
          </form>
          <p className="muted small">
            Each session gets it as its budget, at Anthropic's list prices. A Run whose session reaches it fails with{" "}
            <em>budget reached</em> and waits in your Inbox with Retry. Leave it empty for no budget.
          </p>
          <ManagedAgentsWebhook runner={runner} webhook={runner.managedAgents} onChanged={onChanged} />
        </div>
      )}
    </section>
  );
}

/**
 * A `local` Runner's mapping of model labels to Machine models: a row per label, in the mono face, with a select of
 * the Machine models the Machines serving it offer, each with a ghost Remove, then **Add a model label** and **Save
 * Machine models**. A Run of a mapped label runs only on its Machine model, never on Claude.
 */
function MachineModelMappings({ runner, machines, onChanged }: { runner: Runner; machines: Machine[]; onChanged: (runner: Runner) => void }) {
  const savedRows = runner.machineModels ?? [];
  const shown = JSON.stringify(savedRows);
  const [rows, setRows] = useState(() => savedRows.map((m, key) => ({ ...m, key })));
  const [next, setNext] = useState(savedRows.length);
  // A save here or elsewhere, as another tab's, shows the mapping as saved.
  useEffect(() => {
    const saved = JSON.parse(shown) as { label: string; model: string }[];
    setRows(saved.map((m, key) => ({ ...m, key })));
    setNext(saved.length);
  }, [shown]);
  const { save, busy, error, saved } = useSave();
  const offered = [...new Set(machines.flatMap((m) => m.models.map((model) => model.name)))].sort();
  const edit = (key: number, change: Partial<{ label: string; model: string }>) =>
    setRows((all) => all.map((row) => (row.key === key ? { ...row, ...change } : row)));
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void save(async () => onChanged(await api.setMachineModels(runner.id, rows.map(({ label, model }) => ({ label, model })))));
  };
  return (
    <div className="runner-machine-models" role="group" aria-label="Machine models">
      <h3>Machine models</h3>
      <p className="muted small">
        The model labels its Runs run on a Machine model rather than on Claude. A Run of a mapped label is claimed only by
        a Machine offering its Machine model, and never falls back to Claude; with none set up, it can't start. Labels
        match a Step's model ignoring case. A change applies to Runs not claimed yet.
      </p>
      <form onSubmit={onSubmit} className="model-ids">
        {rows.map((row) => (
          <div key={row.key} className="form-row model-id-row" role="group" aria-label={`Machine model of ${row.label || "a new label"}`}>
            <Field label="Model label">
              <input required className="mono" value={row.label} onChange={(event) => edit(row.key, { label: event.target.value })} />
            </Field>
            <Field label="Machine model">
              <select required className="mono" value={row.model} onChange={(event) => edit(row.key, { model: event.target.value })}>
                <option value="" disabled>
                  Choose one
                </option>
                {[...new Set([...offered, ...(row.model ? [row.model] : [])])].map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            <Button variant="ghost" size="small" onClick={() => setRows((all) => all.filter((r) => r.key !== row.key))}>
              Remove
            </Button>
          </div>
        ))}
        {offered.length === 0 && rows.length === 0 ? (
          <p className="muted small">No Machine serving it offers a Machine model yet: add one with <code>cronk-runner model add</code>.</p>
        ) : (
          <div>
            <Button
              variant="ghost"
              onClick={() => {
                setRows((all) => [...all, { label: "", model: "", key: next }]);
                setNext(next + 1);
              }}
            >
              Add a model label
            </Button>
          </div>
        )}
        <FormError error={error} />
        <Actions>
          <Saved shown={saved} />
          <Button type="submit" disabled={busy}>
            Save Machine models
          </Button>
        </Actions>
      </form>
    </div>
  );
}

/**
 * A `local` Runner's allowlist: the Claude Code permission rules for the tools its Runs may use without asking, one
 * per line, saved for Runs claimed from then on, or reset to the default.
 */
function AllowedTools({ runner, onChanged }: { runner: Runner; onChanged: (runner: Runner) => void }) {
  const shown = (runner.allowedTools ?? []).join("\n");
  const [text, setText] = useState(shown);
  // A save here or elsewhere, as another tab's, shows the list as saved.
  useEffect(() => setText(shown), [shown]);
  const { save, busy, error, saved } = useSave();
  const saveRules = (rules: string[] | null) => save(async () => onChanged(await api.setAllowedTools(runner.id, rules)));
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void saveRules(text.split("\n").map((line) => line.trim()).filter(Boolean));
  };
  return (
    <div className="runner-allowlist" role="group" aria-label="Allowed tools">
      <h3>Allowed tools</h3>
      <p className="muted small">
        The tools its Runs may use without asking, one Claude Code permission rule per line, such as{" "}
        <code>Bash(git:*)</code>. A Run that needs a tool outside the list fails, naming it: widen the list and Retry.
        Cronk's own tools (<code>mcp__cronk</code>) are always allowed. Runs on Claude have their edits accepted, and a
        Repository's committed Claude Code settings add their own rules. Runs on Machine models may read, search and edit
        in their worktree and the allowed directories, and get only the <code>Bash</code>, <code>WebFetch</code> and <code>WebSearch</code> rules;
        the Repository's settings add nothing.
      </p>
      <form onSubmit={onSubmit}>
        <Field label="Allowed tools">
          <textarea
            name="allowedTools"
            className="mono"
            rows={Math.min(Math.max(text.split("\n").length, 4), 14)}
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        {(runner.machineModels ?? []).length > 0 && (runner.notForMachineModels ?? []).length > 0 && (
          <div className="runner-allowlist-skipped" role="group" aria-label="Not applying to Machine models">
            <p className="muted small">Not applying to Machine models, as they would need widening:</p>
            <ul>
              {runner.notForMachineModels!.map((rule) => (
                <li key={rule}>
                  <code>{rule}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
        <Actions>
          <Saved shown={saved} />
          <FormError error={error} />
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void saveRules(null)}>
            Reset to default
          </Button>
          <Button type="submit" disabled={busy}>
            Save allowed tools
          </Button>
        </Actions>
      </form>
    </div>
  );
}

/**
 * A `local` Runner's allowed directories: the absolute paths outside their worktrees its Runs may read and write, such
 * as `/tmp`, one per line, saved for Runs claimed from then on.
 */
function AllowedDirectories({ runner, onChanged }: { runner: Runner; onChanged: (runner: Runner) => void }) {
  const shown = (runner.allowedDirectories ?? []).join("\n");
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const { save, busy, error, saved } = useSave();
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const directories = text.split("\n").map((line) => line.trim()).filter(Boolean);
    void save(async () => onChanged(await api.setAllowedDirectories(runner.id, directories)));
  };
  return (
    <div className="runner-allowlist" role="group" aria-label="Allowed directories">
      <h3>Allowed directories</h3>
      <p className="muted small">
        The directories outside their worktree its Runs may read and write, one absolute path per line, such as{" "}
        <code>/tmp</code>. Any other directory stays denied. All of the Runner's Runs share them, so one Run may read
        what another left there. A read-only Step's Runs may read them but not edit.
      </p>
      <form onSubmit={onSubmit}>
        <Field label="Allowed directories">
          <textarea
            name="allowedDirectories"
            className="mono"
            rows={Math.min(Math.max(text.split("\n").length, 2), 10)}
            spellCheck={false}
            placeholder="/tmp"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        <Actions>
          <Saved shown={saved} />
          <FormError error={error} />
          <Button type="submit" disabled={busy}>
            Save allowed directories
          </Button>
        </Actions>
      </form>
    </div>
  );
}

/**
 * The webhook a Managed Agents Runner's Owner adds in the Anthropic Console, so a session that stops ends its Run at
 * once instead of at the next poll: its URL to copy, and its signing secret to paste, stored encrypted and never shown.
 */
function ManagedAgentsWebhook({
  runner,
  webhook,
  onChanged,
}: {
  runner: Runner;
  webhook: NonNullable<Runner["managedAgents"]>;
  onChanged: (runner: Runner) => void;
}) {
  const [saved, setSaved] = useState(false);
  const save = useSubmit(async (form, element) => {
    setSaved(false);
    onChanged(await api.saveWebhookSecret(runner.id, field(form, "secret")));
    element.reset();
    setSaved(true);
  });
  const [forgetting, setForgetting] = useState(false);
  return (
    <div className="runner-webhook" role="group" aria-label="Webhook">
      <h4>Webhook</h4>
      <ol className="runner-hook-steps">
        <li>
          <div className="runner-hook-snippet">
            <span>
              In the Claude Console, under <strong>Manage → Webhooks</strong>, add an endpoint with this URL, subscribed to{" "}
              <code>session.status_idled</code> and <code>session.status_terminated</code>:
            </span>
            <div className="runner-webhook-url">
              <code aria-label="Webhook URL">{webhook.webhookUrl}</code>
              <CopyButton text={webhook.webhookUrl} label="Copy URL" />
            </div>
          </div>
        </li>
        <li>Paste the endpoint's signing secret, which the Console shows once, below.</li>
      </ol>
      <form onSubmit={save.onSubmit} aria-label="Webhook signing secret" className="runner-webhook-form">
        <div className="form-row">
          <Field label="Signing secret">
            <input name="secret" type="password" required autoComplete="off" placeholder="whsec_…" className="mono" />
          </Field>
          <Button type="submit" disabled={save.busy}>
            {webhook.webhookSecretSaved ? "Replace secret" : "Save secret"}
          </Button>
          <Saved shown={saved} />
        </div>
        <p className="field-hint">
          {webhook.webhookSecretSaved ? (
            <>
              A secret is saved: signed deliveries end Runs at once, and polling stays as the backstop.{" "}
              <Button variant="ghost" size="small" onClick={() => setForgetting(true)}>
                Forget it
              </Button>
            </>
          ) : (
            "No secret yet: Runs end by polling alone, within a few minutes. The secret is stored encrypted and never shown again."
          )}
        </p>
        <FormError error={save.error} />
      </form>
      <ConfirmDialog
        open={forgetting}
        onOpenChange={setForgetting}
        title="Forget the webhook signing secret?"
        confirm="Forget"
        onConfirm={async () => {
          setSaved(false);
          onChanged(await api.forgetWebhookSecret(runner.id));
        }}
      >
        Cronk then refuses the webhook's deliveries, and Runs end by polling alone, within a few minutes. Remove the
        endpoint in the Claude Console too, or the Console disables it once its deliveries keep failing.
      </ConfirmDialog>
    </div>
  );
}

/**
 * How to install the Transcript hook for a subscription Runner's Runs: the snippet to commit, with this Cronk's
 * address in it, the setup steps, and a *Transcript hook* token for each Agent pointed at the Runner, shown once.
 */
function TranscriptHookSetup({ hook, agents }: { hook: TranscriptHook; agents: Agent[] }) {
  const snippet = JSON.stringify(hook.settings, null, 2);
  const host = new URL(hook.script).host;
  return (
    <div className="runner-hook" aria-label="Transcript hook" role="group">
      <h3>Transcript hook</h3>
      <p className="muted small">
        Runs upload their Transcripts through a Claude Code hook this Cronk serves. Its uploads also tell Cronk a Run is
        still working, so a long turn doesn't become lost.
      </p>
      <ol className="runner-hook-steps">
        <li>
          <div className="runner-hook-snippet">
            <span>
              Commit this as <code>.claude/settings.json</code> in each Repository the scheduled tasks work on, merging
              it into any hooks already there:
            </span>
            <pre aria-label="settings.json snippet">{snippet}</pre>
            <div>
              <CopyButton text={snippet} label="Copy snippet" />
            </div>
          </div>
        </li>
        <li>
          Make a Transcript hook token below for the Agent pointed at this Runner, and add it to the cloud environment
          of its scheduled tasks as the variable <code>{hook.tokenVariable}</code>.
        </li>
        <li>
          Give that environment <strong>Full</strong> network access, or add <code>{host}</code> to its{" "}
          <strong>Limited</strong> allowlist, so the hook can reach Cronk.
        </li>
        <li>
          Hooks only run in cloud sessions with one Repository: a scheduled task with several gets no Transcripts.
        </li>
      </ol>
      {agents.length === 0 ? (
        <p className="muted small">No Agent uses this Runner yet: point one at it from its page to make its token.</p>
      ) : (
        agents.map((agent) => <HookToken key={agent.id} agent={agent} variable={hook.tokenVariable} />)
      )}
    </div>
  );
}

/** Makes a *Transcript hook* token for an Agent, showing it once; it is revoked on its own on the Agent's page. */
function HookToken({ agent, variable }: { agent: Agent; variable: string }) {
  const [issued, setIssued] = useState<{ token: AgentToken; secret: string } | null>(null);
  const make = useSubmit(async () => {
    setIssued(await api.issueToken(agent.id, { name: "Transcript hook", access: "write" }));
  });
  return (
    <form onSubmit={make.onSubmit} className="runner-hook-token" aria-label={`Transcript hook token for ${agent.name}`}>
      <Actions>
        <Button type="submit" disabled={make.busy}>
          Make a Transcript hook token for {agent.name}
        </Button>
      </Actions>
      <FormError error={make.error} />
      {issued && (
        <ShownOnce banner="Token made" label={`${variable} for ${agent.name}`} secret={issued.secret}>
          It is listed among {agent.name}'s tokens as <em>Transcript hook</em>, where revoking it stops only the hook's
          uploads.
        </ShownOnce>
      )}
    </form>
  );
}

/** Pastes the token of a trigger waiting for it, beside a link to its routine in claude.ai. */
function TokenPaste({
  runner,
  trigger,
  project,
  onChanged,
}: {
  runner: Runner;
  trigger: Trigger;
  project: string;
  onChanged: (runner: Runner) => void;
}) {
  const paste = useSubmit(async (form) => {
    onChanged(await api.pasteTriggerToken(runner.id, trigger.id, field(form, "token")));
  });
  const name = `${trigger.model} on ${project}`;
  return (
    <form onSubmit={paste.onSubmit} aria-label={`Token for ${name}`} className="runner-token-paste">
      <div className="form-row">
        <Field label={`Token for ${name}`}>
          <input name="token" type="password" required autoComplete="off" />
        </Field>
        <Button type="submit" disabled={paste.busy}>
          Save token
        </Button>
        <a href={trigger.routineUrl} target="_blank" rel="noreferrer">
          Open routine in claude.ai
        </a>
      </div>
      <FormError error={paste.error} />
    </form>
  );
}

/**
 * Starts a Runner setup for a Project: the User picks the Project, and the Agent whose Transcript hook token it makes
 * when several are pointed at the Runner there, then copies the command into their own Claude Code.
 */
function RunnerSetupDialog({
  open,
  onOpenChange,
  runner,
  projects,
  agents,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  runner: Runner;
  projects: ProjectSummary[];
  /** The Agents pointed at the Runner, in every Workspace. */
  agents: Agent[];
}) {
  const [projectId, setProjectId] = useState("");
  const [started, setStarted] = useState<StartedSetup | null>(null);
  useEffect(() => {
    if (!open) {
      setStarted(null);
      setProjectId("");
    }
  }, [open]);
  const project = projects.find((p) => p.id === projectId);
  const choices = project ? agents.filter((a) => a.workspaceId === project.workspaceId) : [];
  const start = useSubmit(async (form) => {
    const agentId = field(form, "agentId");
    setStarted(await api.startRunnerSetup(runner.id, { projectId: field(form, "projectId"), ...(agentId ? { agentId } : {}) }));
  });
  const expiresAt = started ? new Date(started.expiresAt) : null;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Set up with Claude Code"
      description={
        started
          ? undefined
          : `Your own Claude Code creates a claude.ai routine on ${runner.name} for each model label the Project's board uses, with only its Repository and the Cronk connector, and reports their trigger ids back.`
      }
      wide
    >
      {started && expiresAt ? (
        <div className="runner-setup-started">
          {started.warning && (
            <Banner tone="warn" label="Several Repositories">
              <p>{started.warning}</p>
            </Banner>
          )}
          <Field
            label="Command"
            hint={`Paste it into a terminal with Claude Code signed in to your claude.ai account. It works once, until ${clockTime(expiresAt)}.`}
          >
            <textarea readOnly rows={3} value={started.command} className="mono" onFocus={(event) => event.currentTarget.select()} />
          </Field>
          <div>
            <CopyButton text={started.command} label="Copy command" />
          </div>
          <table aria-label="Routines">
            <thead>
              <tr>
                <th>Model</th>
                <th>Model id</th>
                <th>Routine</th>
              </tr>
            </thead>
            <tbody>
              {started.plan.routines.map((routine) => (
                <tr key={routine.label}>
                  <td>
                    <ModelLabel model={routine.label} />
                  </td>
                  <td>
                    <code>{routine.modelId}</code>
                  </td>
                  <td>{routine.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            Claude Code asks which cloud environment to use, and shows you the Transcript hook token of{" "}
            {started.plan.agent.name} to add to it as <code>CRONK_TOKEN</code>. Once it reports back, the routines'
            triggers show on this card, each waiting for the token you generate in claude.ai.
          </p>
          <DialogActions>
            <DialogClose asChild>
              <Button variant="primary">Done</Button>
            </DialogClose>
          </DialogActions>
        </div>
      ) : (
        <form onSubmit={start.onSubmit} className="runner-setup-form">
          <Field label="Project">
            <select name="projectId" required value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="" disabled>
                Choose a Project
              </option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          {choices.length > 1 && (
            <Field label="Transcript hook token of" hint="The Agent whose token the routines' cloud environment uploads Transcripts with.">
              <select name="agentId" required defaultValue="">
                <option value="" disabled>
                  Choose an Agent
                </option>
                {choices.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <FormError error={start.error} />
          <DialogActions>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button type="submit" variant="primary" disabled={start.busy}>
              Make the command
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

/** What removing a Runner does to the Agents pointed at it. */
function agentsLeft(agents: Agent[]): string {
  if (agents.length === 0) return "No Agent uses it.";
  const names = listed(agents.map((a) => a.name));
  return agents.length === 1
    ? `${names} is left with no Runner, so its Runs can't start until you choose another.`
    : `${names} are left with no Runner, so their Runs can't start until you choose others.`;
}

/** What removing a Runner does to its triggers. */
function triggersGoing(triggers: Trigger[]): string {
  if (triggers.length === 0) return "";
  const models = listed(triggers.map((t) => t.model));
  return triggers.length === 1 ? `Its ${models} trigger goes with it, token and all.` : `Its ${models} triggers go with it, tokens and all.`;
}

/** Names in a sentence: "a", "a and b", "a, b and c". */
function listed(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The Machine models a Machine's daemon last announced, each by name with its limit on Runs at once and whether it is
 * up (never while the Machine is offline); and a Machine that can't run Claude says so.
 */
function MachineModels({ machine }: { machine: Machine }) {
  return (
    <ul className="machine-models">
      {!machine.claude && (
        <li>
          <Chip tone="warn">Doesn't run Claude</Chip>
        </li>
      )}
      {machine.models.length === 0 && <li className="muted">No Machine models</li>}
      {machine.models.map((model) => (
        <li key={model.name}>
          <span className="mono">{model.name}</span> <span className="muted small">{model.limit} at once</span>{" "}
          {model.up ? <Chip tone="ok">Up</Chip> : <Chip title={machine.connected ? "Its server didn't answer the last check." : "Its Machine is offline."}>Down</Chip>}
        </li>
      ))}
    </ul>
  );
}

/**
 * The User's paired Machines, each with its name, OS, daemon version, whether it is connected or else its last
 * contact, the `local` Runners it serves and the Machine models it offers, with unpairing; and the form approving a pairing code
 * `cronk-runner login` shows, onto the Runners picked.
 */
function Machines({ localRunners, machines, onChanged }: { localRunners: Runner[]; machines: Machine[] | null; onChanged: () => void }) {
  const [unpairing, setUnpairing] = useState<Machine | null>(null);
  const [approved, setApproved] = useState<Machine | null>(null);
  const refresh = onChanged;
  const approve = useSubmit(async (form, element) => {
    setApproved(null);
    const machine = await api.approvePairing({ userCode: field(form, "userCode"), runnerIds: form.getAll("runnerId").map(String) });
    element.reset();
    setApproved(machine);
    refresh();
  });

  return (
    <Panel
      title="Machines"
      id="machines"
      description={
        <>
          Your own computers paired with Cronk to run your local Runners' Runs. Install the daemon with{" "}
          <code>npm install -g cronk-runner</code>, then run <code>cronk-runner login {location.origin}</code> and
          approve the code it shows here.
        </>
      }
    >
      {machines === null ? (
        <p className="muted">Loading…</p>
      ) : machines.length === 0 ? (
        <p className="muted small">No Machines paired yet.</p>
      ) : (
        <table className="machines">
          <thead>
            <tr>
              <th>Machine</th>
              <th>Daemon</th>
              <th>Serves</th>
              <th>Machine models</th>
              <th>Connection</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {machines.map((machine) => (
              <tr key={machine.id}>
                <td>
                  {machine.name} <span className="muted small">{machine.os}</span>
                </td>
                <td data-label="Daemon">
                  <span className="mono">{machine.daemonVersion}</span>
                  {machine.upgradeTo && <span className="small machine-upgrade"> Upgrade to {machine.upgradeTo}</span>}
                </td>
                <td data-label="Serves">{machine.runners.length ? machine.runners.map((r) => r.name).join(", ") : <span className="muted">No Runners</span>}</td>
                <td data-label="Machine models">
                  <MachineModels machine={machine} />
                </td>
                <td data-label="Connection">
                  {machine.connected ? (
                    "Connected"
                  ) : machine.lastContactAt ? (
                    <RelativeTime at={machine.lastContactAt} />
                  ) : (
                    <span className="muted">Never</span>
                  )}
                </td>
                <td className="cell-actions">
                  <div>
                    <Button variant="ghost" size="small" onClick={() => setUnpairing(machine)}>
                      Unpair
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <ConfirmDialog
        open={unpairing !== null}
        onOpenChange={(open) => !open && setUnpairing(null)}
        title={`Unpair ${unpairing?.name ?? "the Machine"}?`}
        confirm="Unpair"
        onConfirm={async () => {
          if (unpairing) await api.unpairMachine(unpairing.id);
          setUnpairing(null);
          refresh();
        }}
      >
        Its token is revoked, so its daemon can no longer reach Cronk, and the Runs it is running stop. Pair it again with{" "}
        <code>cronk-runner login</code>.
      </ConfirmDialog>
      <form onSubmit={approve.onSubmit} className="machine-approve">
        <h3>Approve a pairing code</h3>
        {localRunners.length === 0 ? (
          <p className="muted small">Set up a local Runner first: a Machine serves your local Runners.</p>
        ) : (
          <>
            <Field label="Code" hint="As `cronk-runner login` shows it. It works for ten minutes.">
              <input name="userCode" required autoComplete="off" className="mono" placeholder="BCDF-GHJK" />
            </Field>
            <fieldset className="machine-runners">
              <legend className="field-label">Runners it serves</legend>
              {localRunners.map((runner, index) => (
                <Check key={runner.id} name="runnerId" value={runner.id} label={runner.name} defaultChecked={index === 0} />
              ))}
            </fieldset>
            <FormError error={approve.error} />
            {approved && <p role="status">Paired {approved.name}. Its daemon receives its token on its next poll.</p>}
            <Actions>
              <Button type="submit" variant="primary" disabled={approve.busy}>
                Approve
              </Button>
            </Actions>
          </>
        )}
      </form>
    </Panel>
  );
}
