"""Train a small, offline reference model on synthetic conversation events.
Run from the project root with Python and CPU PyTorch. No user messages or
evaluation examples are loaded. The Node server only needs the exported JSON.
"""
import json
from pathlib import Path

import torch
from torch import nn

torch.manual_seed(7321)
torch.set_num_threads(1)
topics = ["none", "desserts", "breakfast", "lunch", "dinner", "snack", "rice"]
events = topics + ["filter", "question", "resume"]
size = 16
model = nn.LSTM(len(events), size, batch_first=True)
head = nn.Linear(size, len(topics))
optimizer = torch.optim.Adam([*model.parameters(), *head.parameters()], lr=0.025)


def batch(n, length):
    # Sample switches, resets and intervening questions or filter changes.
    seq = torch.randint(0, len(events) + 5, (n, length))
    extra = torch.randint(len(topics), len(events), seq.shape)
    seq = torch.where(seq < len(events), seq, extra)
    target = torch.zeros(n, dtype=torch.long)
    labels = []
    for column in seq.T:
        target = torch.where(column < len(topics), column, target)
        labels.append(target)
    return nn.functional.one_hot(seq, len(events)).float(), torch.stack(labels, dim=1)


for step in range(450):
    inputs, targets = batch(128, 6)
    optimizer.zero_grad()
    logits = head(model(inputs)[0])
    loss = nn.functional.cross_entropy(logits.transpose(1, 2), targets)
    loss.backward()
    optimizer.step()

with torch.no_grad():
    x, y = batch(4096, 6)
    predicted = head(model(x)[0]).softmax(-1)[:, -1]
    print("Synthetic last-event matches", (predicted.argmax(-1) == y[:, -1]).sum().item(), "/", len(x))
    print("Below confidence threshold", (predicted.max(-1).values < 0.85).sum().item())
    weights = {
        "events": events, "topics": topics, "size": size,
        "input": model.weight_ih_l0.tolist(), "hidden": model.weight_hh_l0.tolist(),
        "bias": (model.bias_ih_l0 + model.bias_hh_l0).tolist(),
        "readout": head.weight.tolist(), "offset": head.bias.tolist(),
    }
    dest = Path(__file__).resolve().parents[1] / "src" / "agent" / "memory-weights.json"
    dest.write_text(json.dumps(weights, separators=(",", ":")) + "\n", encoding="utf-8")
