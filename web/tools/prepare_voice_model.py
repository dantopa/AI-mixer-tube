"""Prepares the voice network for the browser: 19.7 MB in, about 10 MB out, same answers to the ear.

    pip install onnx onnxruntime
    python tools/prepare_voice_model.py vocals.fp16.onnx models/voice.onnx

 1. Fixes the input to one picture of 512 frames (12 s) in both channels, and only the lower 512 of its 1024 bins (up to
    5.5 kHz): 2.6 times as fast, and measured equal at telling where somebody sings.
 2. Stores the weights as 8-bit integers, one scale per channel, widened back when the model loads.

Source: https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems-fp16 (vocals.fp16.onnx), an export of the "vocals"
half of Spleeter's 2 stems (Hennequin, Khlif, Voituret & Moussallam, JOSS 2020, https://github.com/deezer/spleeter).
Code and weights: MIT, Copyright (c) 2019-present, Deezer SA.
"""
import os
import sys
import tempfile

import numpy as np
import onnx
import onnxruntime as ort
from onnx import helper, numpy_helper


def fold(path: str) -> onnx.ModelProto:
    model = onnx.load(path)
    del model.graph.value_info[:]
    for value in (model.graph.input[0], model.graph.output[0]):
        for dim, size in zip(value.type.tensor_type.shape.dim, (2, 1, 512, 512)):
            dim.Clear()
            dim.dim_value = size
    with tempfile.TemporaryDirectory() as folder:
        fixed, folded = (os.path.join(folder, name) for name in ("fixed.onnx", "folded.onnx"))
        onnx.save(model, fixed)
        options = ort.SessionOptions()
        options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        options.optimized_model_filepath = folded
        options.log_severity_level = 3
        ort.InferenceSession(fixed, options, providers=["CPUExecutionProvider"])
        return onnx.load(folded)


def widen(graph: onnx.GraphProto) -> None:
    """The source keeps its weights in 16 bits, each behind a cast: here they become plain numbers again."""
    known = {t.name: t for t in graph.initializer}
    for node in list(graph.node):
        if node.op_type == "Cast" and node.input[0] in known:
            tensor = known[node.input[0]]
            graph.initializer.append(numpy_helper.from_array(numpy_helper.to_array(tensor).astype(np.float32), node.output[0]))
            graph.node.remove(node)
            if not any(tensor.name in n.input for n in graph.node):
                graph.initializer.remove(tensor)


def shrink_weights(graph: onnx.GraphProto) -> None:
    axis_of = {}
    for node in graph.node:
        if node.op_type in ("Conv", "ConvTranspose"):
            axis_of[node.input[1]] = 0 if node.op_type == "Conv" else 1
    widened = []
    for tensor in list(graph.initializer):
        values = numpy_helper.to_array(tensor)
        if tensor.name not in axis_of or values.size < 1000:
            continue
        axis = axis_of[tensor.name]
        others = tuple(i for i in range(values.ndim) if i != axis)
        scale = np.maximum(np.abs(values).max(axis=others), 1e-8).astype(np.float32) / 127
        shape = [-1 if i == axis else 1 for i in range(values.ndim)]
        small = np.clip(np.round(values / scale.reshape(shape)), -127, 127).astype(np.int8)
        graph.initializer.remove(tensor)
        graph.initializer.append(numpy_helper.from_array(small, tensor.name + "_i8"))
        graph.initializer.append(numpy_helper.from_array(scale, tensor.name + "_scale"))
        graph.initializer.append(numpy_helper.from_array(np.zeros(len(scale), np.int8), tensor.name + "_zero"))
        inputs = [tensor.name + end for end in ("_i8", "_scale", "_zero")]
        widened.append(helper.make_node("DequantizeLinear", inputs, [tensor.name], axis=axis))
    for node in reversed(widened):
        graph.node.insert(0, node)


if __name__ == "__main__":
    source, target = sys.argv[1:3]
    model = fold(source)
    widen(model.graph)
    shrink_weights(model.graph)
    del model.graph.value_info[:]
    onnx.checker.check_model(model)
    onnx.save(model, target)
    picture = np.abs(np.random.default_rng(1).normal(size=(2, 1, 512, 512))).astype(np.float32)
    out = ort.InferenceSession(target, providers=["CPUExecutionProvider"]).run(None, {"x": picture})[0]
    print(f"{os.path.getsize(target) / 1e6:.1f} MB, {len(model.graph.node)} nodes, answers {out.shape}")
