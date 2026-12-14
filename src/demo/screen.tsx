// The demo's terminal screen: rules on top, events on the left, alerts on the right. Redraws from the database.
import type { Database } from "bun:sqlite";
import { Box, Text, useStdout } from "ink";
import { useEffect, useState } from "react";
import { alertCards, recentEvents, ruleStatuses, type AlertCard, type RuleStatus, type ScreenEvent } from "./screen-data.ts";

const KIND_COLORS = { queue: "blue", agent: "magenta", adherence: "yellow" } as const;

type Props = { db: Database; getNow: () => Date; speed: number; refreshMs: number };

export function Screen({ db, getNow, speed, refreshMs }: Props) {
  const stdout = useStdout().stdout as NodeJS.WriteStream;
  const [size, setSize] = useState({ columns: stdout.columns, rows: stdout.rows });
  const [now, setNow] = useState(getNow());

  useEffect(() => {
    const timer = setInterval(() => setNow(getNow()), refreshMs);
    const onResize = () => setSize({ columns: stdout.columns, rows: stdout.rows });
    stdout.on("resize", onResize);
    return () => {
      clearInterval(timer);
      stdout.off("resize", onResize);
    };
  }, [getNow, refreshMs, stdout]);

  const rules = ruleStatuses(db, now);
  const rulesHeight = rules.length + 3; // rows, title, borders
  const panelRows = Math.max(3, size.rows - rulesHeight - 4); // leaves room for the panel borders and title, and the footer
  const events = recentEvents(db, now, panelRows);
  const cards = alertCards(db, Math.max(1, Math.floor(panelRows / 4))); // a card is 4 rows tall
  const firingCount = rules.filter((rule) => rule.firing).length;

  return (
    <Box flexDirection="column" width={size.columns} height={size.rows - 1}>
      <Box flexDirection="column" borderStyle="round" paddingX={1}>
        <Box justifyContent="space-between">
          <Text bold>Rules</Text>
          <Text dimColor>{now.toISOString().slice(11, 19)} simulated · {speed}× speed</Text>
        </Box>
        {rules.map((rule) => <RuleRow key={rule.name} rule={rule} />)}
      </Box>
      <Box flexGrow={1}>
        <Panel title="Events">{events.map((event, index) => <EventRow key={index} event={event} />)}</Panel>
        <Panel title="Alerts">{cards.map((card, index) => <AlertCardBox key={index} card={card} />)}</Panel>
      </Box>
      <Box justifyContent="space-between" paddingX={1}>
        <Text dimColor>{rules.length} rules · {firingCount} firing · {rules.length - firingCount} ok</Text>
        <Text dimColor>Ctrl-C to stop</Text>
      </Box>
    </Box>
  );
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box flexDirection="column" borderStyle="round" paddingX={1} width="50%" overflow="hidden">
      <Text bold>{title}</Text>
      {children}
    </Box>
  );
}

function RuleRow({ rule }: { rule: RuleStatus }) {
  return (
    <Box>
      <Box width={2} flexShrink={0}>{rule.firing ? <Text color="red">●</Text> : <Text color="white">○</Text>}</Box>
      <Box width={34} flexShrink={0}><Text wrap="truncate">{rule.name}</Text></Box>
      <Box flexGrow={1}><Text dimColor wrap="truncate">{rule.condition}</Text></Box>
      <Box width={44} flexShrink={0}><Text wrap="truncate">{rule.current}</Text></Box>
      <Box width={9} flexShrink={0}><Text dimColor wrap="truncate">→ {rule.recipient}</Text></Box>
    </Box>
  );
}

function EventRow({ event }: { event: ScreenEvent }) {
  return (
    <Box>
      <Box width={6} flexShrink={0}><Text dimColor>{event.time}</Text></Box>
      <Box width={10} flexShrink={0}><Text color={KIND_COLORS[event.kind]}>{event.kind}</Text></Box>
      <Text wrap="truncate">{event.text}</Text>
    </Box>
  );
}

function AlertCardBox({ card }: { card: AlertCard }) {
  const firing = card.status === "firing";
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={firing ? "red" : "gray"} paddingX={1} flexShrink={0}>
      <Text wrap="truncate">
        <Text bold color={firing ? "red" : "green"}>{firing ? "FIRING " : "CLEARED"}</Text> {card.rule}
        {card.subject && <Text color="yellow"> {card.subject}</Text>}
      </Text>
      <Text dimColor wrap="truncate">
        fired {card.firedAt} · {card.sent ? `told ${card.recipient}` : "sending…"}
        {card.clearedAt && ` · cleared ${card.clearedAt}`}
      </Text>
    </Box>
  );
}
