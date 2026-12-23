"""Turns MODNet (https://github.com/ZHKKKe/MODNet, Apache 2.0) from ONNX into the compact form that
src/lib/effects/portrait.ts runs: a list of steps, and the weights as 16-bit floats.

    pip install onnx numpy onnxruntime
    python convert-portrait.py modnet-256x448.onnx ../assets/portrait modnet.onnx

The network never depends on the size of the picture, so any width and height divisible by 32 works.
"""
import json
import sys

import numpy as np
import onnx
from onnx import helper, numpy_helper

graph = onnx.load(sys.argv[1]).graph
constant = {i.name: numpy_helper.to_array(i) for i in graph.initializer}
for n in graph.node:
    if n.op_type == "Constant":
        constant[n.output[0]] = numpy_helper.to_array(n.attribute[0].t)
nodes = [n for n in graph.node if n.op_type != "Constant"]
same, ids, steps, blobs, offset = {}, {graph.input[0].name: 0}, [], [], 0


def origin(name):
    while name in same:
        name = same[name]
    return name


def ref(name):
    return ids[origin(name)]


def users(name):
    return [n for n in nodes if any(origin(i) == name for i in n.input)]


def weight(array):
    global offset
    blobs.append(np.ascontiguousarray(array).astype(np.float16))
    offset += array.size
    return [offset - array.size, list(array.shape)]


def step(out, **s):
    ids[out] = len(ids)
    steps.append(s)


done = set()
for n in nodes:
    if id(n) in done:
        continue
    a = {x.name: helper.get_attribute_value(x) for x in n.attribute}
    x, out = n.input[0], n.output[0]
    c = [constant.get(origin(i)) for i in n.input]
    if n.op_type in ("Cast", "Reshape", "Expand", "Identity"):
        if c[0] is not None:
            constant[out] = c[0]
        else:
            same[out] = x
    elif n.op_type == "Conv":
        depthwise = a["group"] > 1
        k = c[1].astype(np.float32)
        # ONNX keeps kernels as out, in, height, width.
        k = k.transpose(2, 3, 0, 1) if depthwise else k.transpose(2, 3, 1, 0)
        bias = c[2].astype(np.float32) if len(c) > 2 else np.zeros(c[1].shape[0], np.float32)
        s = dict(op="depthwise" if depthwise else "conv", x=ref(x), k=weight(k), b=weight(bias))
        s.update(stride=a["strides"][0], pad=a["pads"][0])
        after = users(out)
        if len(after) == 1 and after[0].op_type in ("Relu", "Clip"):
            done.add(id(after[0]))
            s["then"] = "relu" if after[0].op_type == "Relu" else "relu6"
            out = after[0].output[0]
        step(out, **s)
    elif n.op_type == "Slice":
        # Half of the channels are normalised with fixed numbers, half with those of the picture. One step does both.
        both = users(origin(x))
        if out not in ids and origin(x) in ids:
            pair = [m for m in both if m.op_type == "Slice"]
            fixed = users(pair[0].output[0])[0]
            own = users(pair[1].output[0])[0]
            assert (fixed.op_type, own.op_type) == ("BatchNormalization", "InstanceNormalization")
            join = users(fixed.output[0])[0]
            assert join.op_type == "Concat"
            scale, bias, mean, var = (constant[origin(i)].astype(np.float32) for i in fixed.input[1:])
            gain = scale / np.sqrt(var + 1e-5)
            step(
                join.output[0],
                op="norm",
                x=ref(x),
                gain=weight(gain),
                shift=weight(bias - mean * gain),
                ownGain=weight(constant[origin(own.input[1])]),
                ownShift=weight(constant[origin(own.input[2])]),
            )
            done.update(id(m) for m in (*pair, fixed, own, join))
    elif n.op_type in ("Relu", "Clip", "Sigmoid"):
        step(out, op={"Relu": "relu", "Clip": "relu6", "Sigmoid": "sigmoid"}[n.op_type], x=ref(x))
    elif n.op_type in ("Add", "Mul"):
        step(out, op=n.op_type.lower(), x=ref(x), y=ref(n.input[1]))
    elif n.op_type == "Concat":
        step(out, op="concat", xs=[ref(i) for i in n.input])
    elif n.op_type == "Resize":
        step(out, op="resize", x=ref(x), by=float(c[-1][-1]))
    elif n.op_type == "GlobalAveragePool":
        step(out, op="average", x=ref(x))
    elif n.op_type == "MatMul":
        w = c[1].astype(np.float32)
        step(out, op="conv", x=ref(x), k=weight(w[None, None]), b=weight(np.zeros(w.shape[1], np.float32)), stride=1, pad=0)
    else:
        raise SystemExit(f"Unknown step {n.op_type}")

out = ref(graph.output[0].name)
json.dump({"steps": steps, "out": out}, open(sys.argv[2] + ".json", "w"), separators=(",", ":"))
np.concatenate([b.ravel() for b in blobs]).astype("<f2").tofile(sys.argv[2] + ".bin")
print(len(steps), "steps,", offset, "numbers")


def check():
    """A small drawn person and the right answer for it. The browser compares its own answer with this one
    before it relies on a graphics card: some drivers calculate wrongly without saying so."""
    import onnxruntime

    height, width = 96, 128
    y, x = np.mgrid[0:height, 0:width]
    picture = np.stack([60 + x, np.full_like(x, 90), 120 + y // 2], -1)
    picture[(x - 64) ** 2 * 42**2 + (y - 100) ** 2 * 44**2 < 44**2 * 42**2] = (40, 60, 130)
    picture[(x - 64) ** 2 * 24**2 + (y - 34) ** 2 * 19**2 < 19**2 * 24**2] = (50, 36, 30)
    picture[(x - 64) ** 2 * 20**2 + (y - 40) ** 2 * 15**2 < 15**2 * 20**2] = (224, 172, 145)
    data = (picture.astype(np.float32) / 127.5 - 1).transpose(2, 0, 1)[None]
    found = onnxruntime.InferenceSession(sys.argv[3]).run(None, {"input": data})[0][0, 0]
    return [round(float(v), 3) for v in found.reshape(6, 16, 8, 16).mean((1, 3)).ravel()]


if len(sys.argv) > 3:
    answer = check()
    print(np.array(answer).reshape(6, 8))
    json.dump({"steps": steps, "out": out, "check": answer}, open(sys.argv[2] + ".json", "w"), separators=(",", ":"))
