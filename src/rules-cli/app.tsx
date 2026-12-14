// The `bun run rules` screen: a menu of rules, and a form to add or edit one.
import { Box, Text, useApp, useInput } from "ink";
import { useEffect, useState } from "react";
import type { Rule } from "../rules-engine/rules.ts";
import type { RulesApi } from "./api.ts";
import { changedFields, FIELDS, newRuleForm, pressKey, ruleForm, toRuleBody, type FormState, type FormValues, type Key } from "./form.ts";

type Screen =
  | { kind: "menu"; selected: number }
  | { kind: "actions"; rule: Rule; selected: number }
  | { kind: "form"; rule: Rule | null; initial: FormValues; form: FormState; errors: string[] };

export function RulesApp({ api }: { api: RulesApi }) {
  const { exit } = useApp();
  const [rules, setRules] = useState<Rule[]>([]);
  const [screen, setScreen] = useState<Screen>({ kind: "menu", selected: 0 });
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = async () => setRules(await api.list());
  useEffect(() => void reload(), []);

  const backToMenu = async (text: string) => {
    await reload();
    setMessage(text);
    setScreen({ kind: "menu", selected: 0 });
  };

  const run = (work: () => Promise<void>) => {
    setBusy(true);
    work().finally(() => setBusy(false));
  };

  useInput((input, key) => {
    if (busy) return;
    if (screen.kind === "menu") {
      const itemCount = rules.length + 1; // "Add a rule" plus each rule
      if (key.escape) return exit();
      if (key.upArrow) return setScreen({ ...screen, selected: Math.max(0, screen.selected - 1) });
      if (key.downArrow) return setScreen({ ...screen, selected: Math.min(itemCount - 1, screen.selected + 1) });
      if (key.return) {
        setMessage("");
        if (screen.selected === 0) {
          const form = newRuleForm();
          return setScreen({ kind: "form", rule: null, initial: form.values, form, errors: [] });
        }
        return setScreen({ kind: "actions", rule: rules[screen.selected - 1]!, selected: 0 });
      }
      return;
    }

    if (screen.kind === "actions") {
      const { rule } = screen;
      if (key.escape) return setScreen({ kind: "menu", selected: 0 });
      if (key.upArrow) return setScreen({ ...screen, selected: Math.max(0, screen.selected - 1) });
      if (key.downArrow) return setScreen({ ...screen, selected: Math.min(2, screen.selected + 1) });
      if (!key.return) return;
      if (screen.selected === 0) {
        const form = ruleForm(rule);
        return setScreen({ kind: "form", rule, initial: form.values, form, errors: [] });
      }
      if (screen.selected === 1) {
        return run(async () => {
          const result = await api.edit(rule.id, { enabled: !rule.enabled });
          await backToMenu(result.ok ? `Turned ${rule.enabled ? "off" : "on"} "${rule.name}"` : result.errors.join("; "));
        });
      }
      return setScreen({ kind: "menu", selected: 0 });
    }

    const result = pressKey(screen.form, toKey(input, key));
    if (result.kind === "cancelled") return void backToMenu("Cancelled, nothing saved");
    if (result.kind === "editing") return setScreen({ ...screen, form: result.state });

    const { rule, initial } = screen;
    run(async () => {
      let saved;
      if (rule) {
        const changes = changedFields(initial, result.values);
        if (Object.keys(changes).length === 0) return backToMenu("No changes");
        saved = await api.edit(rule.id, changes);
      } else {
        saved = await api.add(toRuleBody(result.values));
      }
      if (saved.ok) return backToMenu(`Saved "${saved.rule.name}". The worker checks it from its next tick.`);
      setScreen({ ...screen, form: { ...screen.form, values: result.values }, errors: saved.errors });
    });
  });

  if (screen.kind === "form") return <FormView screen={screen} />;
  return (
    <Box flexDirection="column">
      {message && <Text color="green">{message}</Text>}
      {screen.kind === "menu" ? <MenuView rules={rules} selected={screen.selected} /> : <ActionsView screen={screen} />}
    </Box>
  );
}

function toKey(input: string, key: { return: boolean; upArrow: boolean; escape: boolean; backspace: boolean; delete: boolean }): Key {
  if (key.return) return { kind: "enter" };
  if (key.upArrow) return { kind: "up" };
  if (key.escape) return { kind: "escape" };
  if (key.backspace || key.delete) return { kind: "backspace" }; // macOS's delete key arrives as `delete`
  return { kind: "text", text: input };
}

function MenuView({ rules, selected }: { rules: Rule[]; selected: number }) {
  const items = ["+ Add a rule", ...rules.map((rule) => `${rule.enabled ? "●" : "○"} ${rule.name}${rule.enabled ? "" : " (off)"}`)];
  return (
    <Box flexDirection="column">
      <Text bold>Rules</Text>
      {items.map((item, index) => (
        <Text key={index} color={index === selected ? "cyan" : undefined}>
          {index === selected ? "› " : "  "}
          {item}
        </Text>
      ))}
      <Text dimColor>↑ ↓ choose · Enter select · Esc quit</Text>
    </Box>
  );
}

function ActionsView({ screen }: { screen: Extract<Screen, { kind: "actions" }> }) {
  const items = ["Edit", screen.rule.enabled ? "Turn off" : "Turn on", "Back"];
  return (
    <Box flexDirection="column">
      <Text bold>{screen.rule.name}</Text>
      {items.map((item, index) => (
        <Text key={item} color={index === screen.selected ? "cyan" : undefined}>
          {index === screen.selected ? "› " : "  "}
          {item}
        </Text>
      ))}
      <Text dimColor>↑ ↓ choose · Enter select · Esc back</Text>
    </Box>
  );
}

function FormView({ screen }: { screen: Extract<Screen, { kind: "form" }> }) {
  const { form, errors, rule } = screen;
  return (
    <Box flexDirection="column">
      <Text bold>{rule ? `Edit "${rule.name}"` : "Add a rule"}</Text>
      {errors.map((error) => (
        <Text key={error} color="red">
          ✗ {error}
        </Text>
      ))}
      {FIELDS.slice(0, form.step + 1).map((field, index) => (
        <Text key={field.name} dimColor={index < form.step}>
          {field.question}: <Text color={index === form.step ? "cyan" : undefined}>{form.values[field.name]}</Text>
          {index === form.step && "▌"}
        </Text>
      ))}
      <Text dimColor>Enter next · ↑ back a step · Esc cancel</Text>
    </Box>
  );
}
