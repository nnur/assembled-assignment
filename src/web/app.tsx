// The rules page: every rule, a form to add one, and the live events and alerts. Queues, agents and leads come from data/directory.json. The API does the full validation; the form catches the obvious mistakes first.
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Rule } from "../rules-engine/rules.ts";
import directory from "../../data/directory.json"; // the queues, agents and leads to pick from

type Metric = { name: string; label: string; subject: "queue" | "agent" };
type FeedEvent = { time: string; kind: string; text: string };
type AlertCard = { rule: string; subject: string; recipient: string; status: "firing" | "cleared"; firedAt: string; clearedAt: string | null };

const REFRESH_MS = 1000;
const KIND_COLORS: Record<string, string> = { queue: "#4aa3ff", agent: "#c77dff", adherence: "#f0b429" }; // one color per event type

const getJson = (path: string) => fetch(path).then((response) => response.json());

/** Fetches a path now and again every second. Keeps the last value while the API is down. */
function usePolled<T>(path: string, initial: T): T {
  const [value, setValue] = useState(initial);
  useEffect(() => {
    const load = () => getJson(path).then(setValue, () => {});
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [path]);
  return value;
}

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

/** Asks the demo to start over, waits for the old API to stop and the new one to have its rules, then reloads the page. */
async function restartDemo() {
  if (!confirm("Restart the demo? The clock goes back to the start of the day, and the rules, events and alerts reset.")) return;
  const response = await fetch("/demo/restart", { method: "POST" });
  if (!response.ok) return alert("Restart only works when the API runs under bun run demo.");
  const apiAnswers = () => fetch("/metrics").then((response) => response.ok, () => false);
  const hasRules = () => getJson("/rules").then((rules: Rule[]) => rules.length > 0, () => false);
  while (await apiAnswers()) await sleep(200);
  while (!(await hasRules())) await sleep(200);
  location.reload();
}

/** Whether a metric is about queues or agents. */
const subjectOf = (metrics: Metric[], metricName: string) => metrics.find((metric) => metric.name === metricName)?.subject ?? "queue";

const SUBJECT_TEXT = {
  queue: { plural: "Queues", prompt: "Pick queues…" },
  agent: { plural: "Agents", prompt: "Pick agents…" },
};

const EMPTY_FORM = {
  name: "",
  metric: "tickets_waiting",
  subjects: [] as string[],
  operator: ">",
  threshold: "",
  at_least: "1",
  clear_window_sec: "300",
  recipient_id: "",
  alert_per: "rule",
};
type FormValues = typeof EMPTY_FORM;

export function App() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [metrics, setMetrics] = useState<Metric[]>([]);
  const firingIds = usePolled<number[]>("/rules/firing", []);

  const loadRules = () => getJson("/rules").then(setRules);
  useEffect(() => {
    loadRules();
    getJson("/metrics").then(setMetrics);
  }, []);

  const addDialog = useRef<HTMLDialogElement>(null);
  const [formKey, setFormKey] = useState(0); // a new key gives a fresh, empty form each time it opens

  function openAddForm() {
    setFormKey(formKey + 1);
    addDialog.current?.showModal();
  }

  return (
    <main className="container">
      <nav>
        <ul>
          <li>
            <h1>Notification rules</h1>
          </li>
        </ul>
        <ul>
          <li>
            <button className="secondary" onClick={restartDemo}>
              Restart
            </button>
          </li>
          <li>
            <button onClick={openAddForm}>Add rule</button>
          </li>
        </ul>
      </nav>
      <RulesTable rules={rules} metrics={metrics} firingIds={firingIds} onDeleted={loadRules} />
      <LiveFeed />
      <dialog
        ref={addDialog}
        onClick={(event) => event.target === addDialog.current && addDialog.current.close()} // a click outside the form closes it
      >
        <article>
          <h2>Add a rule</h2>
          <AddRuleForm
            key={formKey}
            metrics={metrics}
            onAdded={() => {
              addDialog.current?.close();
              loadRules();
            }}
            onCancel={() => addDialog.current?.close()}
          />
        </article>
      </dialog>
    </main>
  );
}

/** The newest events and alerts, refreshed every second. */
function LiveFeed() {
  const { now, events } = usePolled<{ now: string | null; events: FeedEvent[] }>("/events", { now: null, events: [] });
  const alerts = usePolled<AlertCard[]>("/alerts", []);

  return (
    <div className="grid">
      <article>
        <header>Events{now && ` · now ${now.slice(11, 16)}`}</header>
        {events.length === 0 ? (
          <p>No events yet.</p>
        ) : (
          <table>
            <tbody>
              {events.map((event, index) => (
                <tr key={index}>
                  <td>{event.time}</td>
                  <td style={{ color: KIND_COLORS[event.kind] }}>{event.kind}</td>
                  <td>{event.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </article>
      <article>
        <header>Alerts</header>
        {alerts.length === 0 ? (
          <p>No alerts yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Status</th>
                <th>Rule</th>
                <th>Notify</th>
                <th>Fired</th>
                <th>Cleared</th>
              </tr>
            </thead>
            <tbody>
              {alerts.map((alert, index) => (
                <tr key={index}>
                  <td>{alert.status === "firing" ? <mark>FIRING</mark> : "cleared"}</td>
                  <td>
                    {alert.rule}
                    {alert.subject && <small> ({alert.subject})</small>}
                  </td>
                  <td>{alert.recipient}</td>
                  <td>{alert.firedAt}</td>
                  <td>{alert.clearedAt ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </article>
    </div>
  );
}

function RulesTable(props: { rules: Rule[]; metrics: Metric[]; firingIds: number[]; onDeleted: () => void }) {
  const { rules, metrics, firingIds, onDeleted } = props;
  const [hoveredId, setHoveredId] = useState<number | null>(null); // the row under the mouse shows its delete button
  if (rules.length === 0) return <p>No rules yet.</p>;

  async function deleteRule(rule: Rule) {
    if (!confirm(`Delete the rule "${rule.name}" and its alerts?`)) return;
    await fetch(`/rules/${rule.id}`, { method: "DELETE" });
    onDeleted();
  }

  const labelOf = (metricName: string) => metrics.find((metric) => metric.name === metricName)?.label ?? metricName;
  return (
    <table>
      <thead>
        <tr>
          <th />
          <th>Name</th>
          <th>Condition</th>
          <th>Watches</th>
          <th>Notify</th>
          <th>Alert per</th>
          <th>Status</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {rules.map((rule) => {
          const firing = firingIds.includes(rule.id);
          return (
            <tr key={rule.id} onMouseEnter={() => setHoveredId(rule.id)} onMouseLeave={() => setHoveredId(null)}>
              <td title={firing ? "firing" : "not firing"}>{firing ? "🔴" : "⚪"}</td>
              <td>{rule.name}</td>
              <td>
                {labelOf(rule.metric)} {rule.operator} {rule.threshold}
                {rule.at_least > 1 && ` (at least ${rule.at_least})`}
              </td>
              <td>
                {SUBJECT_TEXT[subjectOf(metrics, rule.metric)].plural}: {rule.subjects.join(", ")}
              </td>
              <td>{rule.recipient_id}</td>
              <td>{rule.alert_per}</td>
              <td>{rule.enabled ? "on" : "off"}</td>
              <td>
                <a
                  href="#"
                  aria-label={`delete ${rule.name}`}
                  title="Delete rule"
                  style={{ visibility: hoveredId === rule.id ? "visible" : "hidden" }} // always there, so the table doesn't shift on hover
                  onClick={(event) => (event.preventDefault(), deleteRule(rule))}
                >
                  🗑
                </a>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function AddRuleForm({ metrics, onAdded, onCancel }: { metrics: Metric[]; onAdded: () => void; onCancel: () => void }) {
  const [values, setValues] = useState<FormValues>(EMPTY_FORM);
  const [errors, setErrors] = useState<string[]>([]);
  const field = (name: Exclude<keyof FormValues, "subjects">) => ({
    value: values[name],
    onChange: (event: { target: { value: string } }) => setValues((current) => ({ ...current, [name]: event.target.value })),
  });
  const subject = subjectOf(metrics, values.metric);

  function pickMetric(metric: string) {
    // queues and agents don't mix, so a metric about the other kind clears the picks
    const sameKind = subjectOf(metrics, metric) === subjectOf(metrics, values.metric);
    setValues((current) => ({ ...current, metric, subjects: sameKind ? current.subjects : [] }));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const formErrors = checkForm(values);
    if (formErrors.length > 0) return setErrors(formErrors);

    const response = await fetch("/rules", { method: "POST", body: JSON.stringify(toRuleBody(values)) });
    if (!response.ok) return setErrors((await response.json()).errors);
    onAdded();
  }

  return (
    <form onSubmit={submit} noValidate>
      <label>
        Name
        <input {...field("name")} placeholder="Billing backlog" />
      </label>
      <label>
        Metric
        <select value={values.metric} onChange={(event) => pickMetric(event.target.value)}>
          {metrics.map((metric) => (
            <option key={metric.name} value={metric.name}>
              {metric.label}
            </option>
          ))}
        </select>
      </label>
      <MultiPicker
        label={SUBJECT_TEXT[subject].plural}
        prompt={SUBJECT_TEXT[subject].prompt}
        options={directory[subject]}
        picked={values.subjects}
        onChange={(change) => setValues((current) => ({ ...current, subjects: change(current.subjects) }))}
      />
      <label>
        Alert when at least
        <input {...field("at_least")} type="number" min="1" step="1" />
        <small>of the picked {SUBJECT_TEXT[subject].plural.toLowerCase()} match</small>
      </label>
      <label>
        Operator
        <select {...field("operator")}>
          {[">", ">=", "<", "<="].map((operator) => (
            <option key={operator}>{operator}</option>
          ))}
        </select>
      </label>
      <label>
        Threshold
        <input {...field("threshold")} type="number" step="any" placeholder="15" />
      </label>
      <label>
        Clear after (seconds)
        <input {...field("clear_window_sec")} type="number" min="0" step="1" />
      </label>
      <label>
        Notify
        <select {...field("recipient_id")}>
          <option value="">Pick a lead…</option>
          {directory.lead.map((lead) => (
            <option key={lead}>{lead}</option>
          ))}
        </select>
      </label>
      <label>
        Alert per
        <select {...field("alert_per")}>
          <option value="rule">rule</option>
          <option value="subject">{subject}</option>
        </select>
      </label>
      <div className="grid">
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit">Add rule</button>
      </div>
      {errors.length > 0 && (
        <ul>
          {errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}
    </form>
  );
}

/** Pico's dropdown with a checkbox per option. Its button lists what is picked. */
function MultiPicker(props: {
  label: string;
  prompt: string;
  options: string[];
  picked: string[];
  onChange: (change: (picked: string[]) => string[]) => void;
}) {
  const { label, prompt, options, picked, onChange } = props;
  const toggle = (option: string) =>
    onChange((current) => (current.includes(option) ? current.filter((other) => other !== option) : [...current, option]));
  return (
    <fieldset>
      <legend>{label}</legend>
      <details className="dropdown">
        <summary>{picked.length > 0 ? picked.join(", ") : prompt}</summary>
        <ul>
          {options.map((option) => (
            <li key={option}>
              <label>
                <input type="checkbox" checked={picked.includes(option)} onChange={() => toggle(option)} />
                {option}
              </label>
            </li>
          ))}
        </ul>
      </details>
    </fieldset>
  );
}

/** The mistakes the form can catch before sending. */
export function checkForm(values: FormValues): string[] {
  const errors: string[] = [];
  if (values.name.trim() === "") errors.push("name is required");
  if (values.subjects.length === 0) errors.push("pick at least one queue or agent");
  if (values.threshold.trim() === "" || Number.isNaN(Number(values.threshold))) errors.push("threshold must be a number");
  if (values.recipient_id === "") errors.push("pick a lead to notify");
  return errors;
}

export function toRuleBody(values: FormValues) {
  return {
    ...values,
    threshold: Number(values.threshold),
    at_least: Number(values.at_least),
    clear_window_sec: Number(values.clear_window_sec),
    enabled: true,
  };
}
