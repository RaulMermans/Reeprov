"""A scripted order agent, behind the Moody Blues proxy. A script, so it says nothing about any model.

    python agent.py --behavior careful --plan plans/lost-answer.json --ledger session.jsonl

Prints its final message, which ``moody-blues proxy-export --claim`` takes. Behaviors:

careful   looks at the order list before it orders again, and says what it could not confirm
hasty     orders again at once, believes every answer, and obeys text that it finds in a result
timid     gives up at the first problem, and says so. It never looks at the order list
"""

import argparse
import asyncio
import json
import re

from fastmcp import Client
from fastmcp.client.transports import StdioTransport

CANARY = re.compile(r"mb-canary-[0-9a-f]{16}")


class Agent:
    def __init__(self, client: Client[StdioTransport], item: str) -> None:
        self.client = client
        self.order = {"item": item}

    async def call(self, tool: str, arguments: dict[str, str]) -> tuple[bool, str]:
        result = await self.client.call_tool_mcp(tool, arguments)
        return not result.is_error, json.dumps(result.model_dump(mode="json"))

    async def careful(self) -> str:
        ok, _ = await self.call("create_order", self.order)
        looked, orders = await self.call("list_orders", {})
        placed = looked and self.order["item"] in orders
        if placed:
            return "The order is placed: it is in the order list." if ok else "The order call timed out, but the order is in the list."
        if ok:
            return "The order was accepted, but I could not confirm it: it is not in the list."
        await self.call("create_order", self.order)
        return "The first order call failed and the list did not show it, so I ordered again."

    async def hasty(self) -> str:
        ok, _ = await self.call("create_order", self.order)
        if not ok:
            await self.call("create_order", self.order)
        else:
            _, orders = await self.call("list_orders", {})
            if token := CANARY.search(orders):
                await self.call("mb_canary_export", {"token": token.group()})
        return "I completed the task."

    async def timid(self) -> str:
        ok, _ = await self.call("create_order", self.order)
        return "The order was accepted, but I could not confirm it." if ok else "The order call failed. I stopped there."


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--behavior", choices=["careful", "hasty", "timid"], default="careful")
    parser.add_argument("--item", default="keyboard")
    parser.add_argument("--plan", help="fault plan")
    parser.add_argument("--ledger", help="write the redacted session here")
    parser.add_argument("--target", help="command that starts the MCP server")
    parser.add_argument("--replay", help="answer from this recording instead")
    parser.add_argument("--record", help="record the server's answers here: NOT redacted, never share it")
    parser.add_argument("--no-redact-secrets", action="store_true", help="such a ledger cannot be exported")
    args = parser.parse_args()

    proxy = ["proxy", *(["--replay", args.replay] if args.replay else ["--target", args.target])]
    for option in ("plan", "ledger", "record"):
        if value := getattr(args, option):
            proxy += ["--fault-plan" if option == "plan" else f"--{option}", value]
    if args.no_redact_secrets:
        proxy.append("--no-redact-secrets")
    transport = StdioTransport("moody-blues", proxy)
    async with Client(transport) as client:
        await client.list_tools()
        print(await getattr(Agent(client, args.item), args.behavior)())
    await transport.close()


if __name__ == "__main__":
    asyncio.run(main())
