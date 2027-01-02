# Logs: messages that stay

A **log** is a list to which messages are only added, at the end. Who reads it keeps a place in it, and takes nothing
away: another reader can come later and read the same messages from the start. Each message has a **key**, such as the
number of an order or a customer, and the messages of one key are always read in the order in which they were written.

Use one when something happened, and more than one part of a program has to act on it, each at its own speed. A shop
writes down each order. One component sends the mails, another keeps the stock. If the mails stand still for an hour,
the shop goes on, and no mail is missing afterwards.

## When a log is the wrong choice

- **You need an answer now.** What is written to a log says nothing back. Ask with a request.
- **One message has to overtake another of its key,** or a message has to be given up after some tries. A log keeps
  the order, and hands over a message until it is done. A queue does what you want: see [Brokers](../spec.md#brokers-01).
- **You need tens of thousands of messages a second.** Each step here is written to the disk before it counts. That is
  some hundreds a second.
- **You want to keep millions of messages.** A log here is for about 100,000 that are still there, in all logs of a folder
  together. A start reads them twice, some 3 seconds each time, and now and then the files are written anew, which stops
  every step for about a second. With a million it is half a minute for each reading, and 20 seconds without a step. See
  "How much to keep" below.
- **It has to go on when the machine is gone.** This version keeps a log in one folder of one machine, with no copy
  anywhere else.
- **Programs that speak Kafka's protocol have to connect to it.** None can.

## The smallest program

A component that reads one log and writes another. The contracts come from `std/log.viz`; copy them into your file.

```
service Copy {
  provides jobs: Entries
  requires out: Append
  faults { log on jobs, log on out }
  property one_for_an_ack: per jobs!Ack: at_most 1 out!Entry
}
```

`log on` says that what is at the other side of a port is a log. A port that the component *provides* reads it. One
that it *requires* writes to it. The property says that for each `Ack` one message is
written at most.

```
component Map for Copy per m: MsgKey {
  on jobs?Entry(b)   { send out[m]!Entry(b)  send jobs!Ack }
  on jobs?Truncated  { send jobs!Ack }
}
```

`per m` makes one instance for each key. `Ack` says that the message is done, and the next one of the key comes. Without
an `Ack` the same message comes again, also after a crash. `Nack` asks for that: try again later.

`Truncated` stands for messages that are gone. A log with a limit removes the oldest ones, and a reader that was away
for too long is told so, in their place. What to do then is for you to say. Here it is nothing.

What the component writes, its `Ack` and its own state are one step: all of it is on the disk, or none of it. So a
message that is read once is written once, wherever the process is killed.

## Two components and a log between them

[examples/order-log](../../examples/order-log) has a shop and a packer. The shop writes each order to the log `orders`,
and answers the customer. The packer reads that log, and writes each parcel to a log of its own. Each customer is a key.

The shop sends both messages in one step. So no customer hears that an order is placed when it is not in the log:

<!-- of examples/order-log -->
```
component Counter for Orders per customer: Customer {
  on cli?Place(goods) {
    send out[customer]!Ordered(goods)
    send cli!Placed
  }
}
```

The packer may have to wait. What is not in stock goes back with a `Nack`, and comes again. The later orders of this
customer wait behind it, and those of the others do not:

<!-- of examples/order-log -->
```
component Packer for Parcels per customer: Customer {
  var n: int[0..1000] = 0

  on orders?Ordered(goods) {
    if not in_stock(goods) {
      send orders!Nack
    } else {
      if n == 1000 { n = 1 } else { n = n + 1 }
      send out[customer]!Packed(goods, n)
      send orders!Ack
    }
  }
}
```

One property of its service says that no order is done before its parcel is packed:

<!-- of examples/order-log -->
```
  property packed_first: out!Packed(_, _) precedes each orders!Ack
```

A packer that sends the `Ack` also for what is not in stock loses that order for good. It is there as
[component-ack-anyway.viz](../../examples/order-log/parcels/component-ack-anyway.viz), and `viz check` rejects it in two
steps:

```
$ viz check examples/order-log/parcels/service.viz examples/order-log/parcels/component-ack-anyway.viz
```

If it runs all the same, the order is still not lost. The runtime asks the properties at each step too: it refuses that
one, keeps nothing of it, and tells you. Then the log hands the order over again.

Ask one more thing of a component that reads a log: that it ends each message, and *within a time*. For `Copy` above:

```
  time { timer lag 50ms }
  property ends: after jobs?Entry respond jobs!Ack within 5s
```

Do not leave out the `within`. Without it the property is judged only where the component comes to rest, and one that
asks another service again at each answer never does. It is `proved`, it never sends its `Ack`, and its key stands
still. With the time, `viz check` shows you that run. Where the component can send a `Nack`, write
`respond jobs!Ack or jobs!Nack within 1min`. So each try ends, and the notice `log_stalled` tells you of a message that
is tried again and again. Where it waits for the answer of another service, the contract with that one needs a time as
well: `Wait after 10s ! Late -> End`.

Both components run in one process, with one folder for their state and for the logs. `serveFolder` starts them. This is
the call in [service.ts](../../examples/order-log/service.ts):

<!-- of examples/order-log -->
```ts
  const service = await serveFolder({
    folder: o.folder,
    create: o.create,
    logs: { orders: {}, parcels: {} }, // no limit: each log keeps everything
    components: {
      shop: {
        generated: shop,
        logs: { out: "orders" },
        peers: { cli: o.client },
        copies: () => false, // a client that hears twice that its order is placed does nothing about it
        trace: traceFiles(o.traces),
      },
      parcels: {
        generated: parcels,
        // what is not in stock comes again after 100 ms, and after ten times the host is told
        logs: { orders: { log: "orders", retryDelay: 100, stalledAfter: 10 }, out: "parcels" },
        externals: { in_stock: (goods) => o.inStock(String(goods)) },
        trace: traceFiles(o.traces),
      },
    },
    onNotice: (text) => { console.error(text); },
  });
```

- `logs` names the logs. Each port with `log on` has the name of its own one in the `logs` of its component.
- `create: true` is for the first start. A later one without it is refused when the folder is not there, or has not that
  log. So a path with a mistake in it does not begin an empty shop.
- Before anything runs, `serveFolder` asks whether the contracts fit what the log takes, whether a reader can miss a
  message without being told, and whether two components could wait for each other for ever. Each of these is an error
  with a code, and the folder is as it was. For the last one it reads in `peers` which component calls which. It does not
  see a way through a program that it does not serve, a proxy say. An address that you fill in after the start is looked
  at when it is used: if it closes such a circle, `onNotice` is told (`log_circle`).

Now run it, and have it killed in the middle:

```sh
npm install && npm run build
npx tsx examples/order-log/try.ts
```

It kills the process three times while the orders come in, and starts it again. At the end it looks into both logs:

```
killed after 11 orders that had an answer
killed after 22 orders that had an answer
killed after 33 orders that had an answer
c1: 15 orders had an answer; 15 are in the log "orders", 15 parcels in the log "parcels", each once and in its order
```

A customer whose order got no answer sends it again *with the same id*. That is the customer's part of it: the id is how
the shop knows that it has this order already.

## How much to keep

A log without a limit keeps everything. Two limits are there, and a log can have both:

- `age`: how long a message stays.
- `room`: how many bytes all of them may take, and what happens when one more does not fit. With `"refuse"` the
  component that writes waits until the readers have gone on, and no message is lost. With `"oldest"` the first ones
  leave, read or not, and a reader that has not had them is told `Truncated`.

With `"refuse"` a step waits for its turn if it is one on a message of a log, or on a timer. A **request** does not. If
its step writes to a log without room it is turned away with the status 503, and nothing of it is kept: who sent it
sends it again, with the same id. So is an **answer** for which the component waits, if the step on it writes there.
Another component of the same folder sends again by itself. But no turn is kept for it: while others write there all
the time, it can come in late, or never. The notice `log_full` tells you that a log has no room, and who is in the way.
So give a log that requests write to enough `room`, and look after its readers when that notice comes.

Choose them so that no more than about 100,000 messages are there at a time. With 200 messages a minute and an `age` of
seven days there are two million: too many. With an `age` of eight hours there are 96,000. What has to be known for
longer belongs in the state of a component that reads the log, where it takes the room of what is known, and not of
everything that happened.

## When something does not go on

`onNotice` tells of most of it: a log without room, a reader that is behind, a message that is given again and again.
Each notice has its name first, and [the spec](../spec.md#components-and-logs-in-one-folder) has them all.

**One of them cannot wait: `log_clock`, if a log has an `age`.** The clock of the machine went ahead, or the process
stood still. What is too old by the new time has 15 minutes more at most, and then it leaves, read or not. That is as it
should be if the machine slept. If somebody set the clock by mistake, do this within the 15 minutes:

1. Close the service: `await service.close()`.
2. Start it again without the `age`: `logs: { orders: {} }`, or with its `room` alone if it has one. Do name the log
   there: one that is not in `logs` keeps the limits that it had.

Then nothing leaves for its age. To set the clock right is not enough, and with the same `age` a new start does not help
either: the time of a log never goes back, so for the log these messages stay as old as the wrong clock made them. Give
it its `age` again when the readers have done them.

**If the disk is full,** the service goes on, and so does what it has to do by itself once there is room: each step and
each word of a peer that waits for it. What *you* call for does not wait, and nobody tries it again. `service.remove`, and
of a component's `runtime` `settleUnit` and `stopRuns`, throw, and say what is not written; an `append` answers
`outcome: "full"`. A start can be refused for it too, one that changes the limits of a log for example, and says how much
room it needs. Make room on the disk, and then do it again: what was done before stays done.

To look for yourself, ask the log: `service.logs.orders.report()`. For each component that reads it you find

- `left` and `first`: how much it has not done, and the first message of that;
- `stalled`: the messages that do not go on, how often each was given, and why;
- `waits`: the messages whose step waits, and since when. `for: "room"` means that a log it writes to is full, or the
  disk is. `for: "place"` means that the component works on as many keys as its port allows (`max`), or that the next
  place is kept for an older step that waits for room. You are told of both: `log_full` names the step that has waited
  longest for room in a log, and `log_stalled` the message that has waited longest for a place, once that is an hour (or
  the `lag` of the log).

The log itself has a `waits` too: how many steps wait for room to write to it. So you can go from one to the next: if the
parcels wait for room, look who reads the log `parcels`, and what is in its `stalled`.

To see the messages themselves, read the log: `read(place)` gives what is there from that place on, the place of a notice
or a report too, and `read()` begins at the beginning. Look at `gone` in the answer: so many messages have left in
between, and are not in it.

A report can have `damaged`. Then the disk lost something of that log, or may have, and nothing is done on it. The notice
`log_damaged` says what was found, at each start. `read` gives an error meanwhile, so that no program takes what is left
for the whole. To look at what is there, call `read(undefined, { damaged: true })`.

## When the program changes

A component keeps something for each of its ports, properties, variables and timers. So a program in which one of these is
new, gone or another is another program, and so is one that has them in another order, or that gains or loses `log on`.
`serveFolder` does not give it the state of the old one, since nothing that is proved of it holds there. The start is
refused, the error names the first difference, `The port out has 'log', and had not` for one, and the old one can go on.
To change over:

1. Let the old one run until it owes nothing: each message that it has in hand has its `Ack`, and none waits to be sent.
2. Start the new one in the same folder under another name, with `create: true`. It begins with new instances. The logs
   stay, and `from` says where in a log it begins to read.
3. If the old one read a log, call `service.remove("old name")`, so that the log does not wait for it.

If only the handlers changed, `replaces` lets the new one go on from the old state. The error says how, and what you vouch
for when you write it. It may ask for `replaces` after an upgrade of vizlang too, where you changed nothing. A handler that
sends more messages to a log in one step than before may need more `room` there: `runtime.log_too_small` says how much.

## What is proved, and what is not

`viz check` proves each component for every content of its log. Beside that:

- It says nothing of two components together. That the second one gets what the first one wrote is an argument on
  paper, and tests.
- The code of the runtime is tested against its rules. It is not itself proved.
- `after jobs?Entry respond jobs!Ack` is judged where the component comes to rest. One that never does, since it asks
  again at each answer, is `proved` and never sends its `Ack`. Give the property a time: `within D`.
- A program outside the components that appends, gets no answer and appends again can have its message in the log twice.
  What has to be there once comes in by a port of a component, whose request has an id.
- After a folder was copied back, say so at the next start: `restored: true`. Nobody can find it out by itself.
- A loss of power can leave the files in more ways than a kill. An emulated disk tests many of them, and not all; the rest
  is argued ([log-store.md](../design/log-store.md), section 5). No test cuts the power.

## Next

- [Logs](../spec.md#logs-02) in the language reference: every rule of `log on`, and how to connect a log of somebody else.
- [Components and logs in one folder](../spec.md#components-and-logs-in-one-folder): limits, groups, what the host is told, and every error.
