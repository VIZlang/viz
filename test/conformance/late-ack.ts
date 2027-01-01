// Programs whose component answers a job in a later step than the one that took it: the time of the delivery can then end before the
// broker takes the `Ack`, the broker sends the job again, and the `Ack` comes after all (rules 9 to 11 of docs/design/f9-redelivery-proof.md).
// No example and no other case has that.
const service = (faults = "", port = " max 1", order = "") => `type K = opaque
contract Deliver { key m: K  message Job  message Ack  message Nack  queue 1${order}
  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Done  Working ! Nack -> Ready } }
contract Ctl { message Go(yes: bool)  queue 1  protocol { initial I  I ? Go -> I } }
service W { provides jobs: Deliver${port}  provides ctl: Ctl  faults { redeliver on jobs${faults} } }
`;
const component = (answer = "if yes { send jobs[last]!Ack } else { send jobs[last]!Nack }") => `component C for W {
  var last: K
  on jobs[m]?Job { last = m }
  on ctl?Go(yes) { if last != none { ${answer}  last = none } }
}
`;
export const LATE_ACK: readonly (readonly [name: string, service: string, component: string])[] = [
  ["a late Ack", service(), component()],
  // (each send of a message is answered with an `Ack`, so the next message can come while the second one is on its way: only what the runtime made of the late one tells it that the message is over)
  ["a late Ack, no Nack", service(), component("send jobs[last]!Ack")],
  ["a late Ack, dead_letter", service(", dead_letter 2 on jobs"), component()],
  ["a late Ack, reorder", service(", reorder 1 on jobs"), component()],
  ["a late Ack, order none", service("", " max 1", "  order none"), component()],
  ["a late Ack, dedup", service(", dead_letter 2 on jobs", " max 1 dedup"), component()],
  ["a late Ack, dup", service(", dup 1 on jobs"), component()],
  ["a late Ack, loss", service(", dead_letter 2 on jobs, loss 1 on jobs"), component()],
  ["a late Ack, per",
    service(", dead_letter 2 on jobs", "").replace(/contract Ctl.*\n/, "").replace("  provides ctl: Ctl", "  time { timer lag 1ms }"),
    "component C for W per m: K {\n  timer t\n  on jobs?Job { start t after 5ms }\n  on t { send jobs!Ack }\n}\n"],
];
