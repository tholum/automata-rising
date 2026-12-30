#!/usr/bin/python3 -I
"""Convert an unprivileged list of CIDRs and Unix expirations to one nft transaction."""
import heapq
import ipaddress as ip
import os
from pathlib import Path
import pwd
import stat
import subprocess
import time


def elements(lines, allow, now):
    # Overlapping CIDRs may expire independently. Sweep their endpoints, giving
    # each disjoint interval the longest matching lifetime (zero is permanent).
    starts = {4: {}, 6: {}}
    forever = 2**63
    for line in lines:
        cidr, timestamp = line.split()
        net = ip.ip_network(cidr)
        until = int(timestamp) or forever
        if until <= now or any(a.version == net.version and a.overlaps(net) for a in allow):
            continue
        if until != forever and until >= 253402300800:
            raise ValueError("invalid expiry")
        lo, hi = int(net.network_address), int(net.broadcast_address) + 1
        starts[net.version].setdefault(lo, []).append((-until, hi))
        starts[net.version].setdefault(hi, [])
    for version, events in starts.items():
        active = []
        points = sorted(events)
        address = ip.IPv4Address if version == 4 else ip.IPv6Address
        for lo, hi in zip(points, points[1:]):
            for item in events[lo]:
                heapq.heappush(active, item)
            while active and active[0][1] <= lo:
                heapq.heappop(active)
            if active:
                until = -active[0][0]
                ttl = "" if until == forever else f" timeout {until-now}s"
                span = str(address(lo)) if hi == lo+1 else f"{address(lo)}-{address(hi-1)}"
                yield f"add element inet automatarising blocked{version} {{ {span}{ttl} }}"


def main():
    fd = os.open("/var/lib/automatarising/blocks", os.O_NOFOLLOW | os.O_NONBLOCK | os.O_RDONLY)
    with os.fdopen(fd, encoding="ascii") as source:
        info = os.fstat(fd)
        if (not stat.S_ISREG(info.st_mode) or info.st_uid != pwd.getpwnam("automata").pw_uid
                or info.st_size > 4 * 1024 * 1024):
            raise ValueError("unsafe block file")
        lines = source.read(4 * 1024 * 1024 + 1)
        if len(lines) > 4 * 1024 * 1024:
            raise ValueError("block file too large")
    allow = [ip.ip_network("127.0.0.0/8"), ip.ip_network("::1/128")]
    allow.extend(ip.ip_network(a.strip()) for a in os.getenv("AR_ALLOW", "").split(",") if a.strip())
    base = Path(__file__).with_name("automatarising.nft").read_text()
    changes = "\n".join(elements(lines.splitlines(), allow, int(time.time())))
    subprocess.run(["/usr/sbin/nft", "-f", "-"], input=base + "\n" + changes + "\n",
                   text=True, check=True, timeout=15)


if __name__ == "__main__":
    main()
