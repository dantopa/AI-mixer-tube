"""Prepares the beat network for the browser: 10.6 MB and 4749 nodes in, 4.6 MB and about 1100 nodes out, same answers.

    pip install onnx onnxruntime
    python tools/prepare_model.py beat_this_small0.onnx public/models/beats.onnx

 1. Fixes the input to the 750 frames (15 s) the app feeds it, so that ONNX Runtime can work out every shape beforehand.
 2. Keeps one copy of the constants that repeat in every layer (the rotary position tables).
 3. Stores the weights as 16-bit floats, widened back when the model loads. Largest change in a logit: 0.03.

Source: https://huggingface.co/openmirlab/beat-this-onnx (beat_this_small0.onnx, SHA-256 74b5d843...6455846d), an export of
"Beat This!" (Foscarin, Schlueter & Widmer, ISMIR 2024, https://github.com/CPJKU/beat_this). Code and weights: MIT,
Copyright (c) 2024 Institute of Computational Perception, JKU Linz.
"""
import os
import sys
import tempfile

import numpy as np
import onnx
import onnxruntime as ort
from onnx import TensorProto, helper, numpy_helper

FRAMES = 750


def fold(path: str) -> onnx.ModelProto:
    model = onnx.load(path)
    for value, shape in [(model.graph.input[0], (1, FRAMES, 128)), *((o, (1, FRAMES)) for o in model.graph.output)]:
        for dim, size in zip(value.type.tensor_type.shape.dim, shape):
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


def share_constants(graph: onnx.GraphProto) -> None:
    first: dict = {}
    renamed: dict = {}
    for tensor in list(graph.initializer):
        values = numpy_helper.to_array(tensor)
        key = (values.shape, values.dtype.str, values.tobytes())
        if key in first:
            renamed[tensor.name] = first[key]
            graph.initializer.remove(tensor)
        else:
            first[key] = tensor.name
    for node in graph.node:
        for i, name in enumerate(node.input):
            if name in renamed:
                node.input[i] = renamed[name]


def halve_weights(graph: onnx.GraphProto) -> None:
    casts = []
    for tensor in list(graph.initializer):
        if tensor.data_type != TensorProto.FLOAT or np.prod(tensor.dims) < 64:
            continue
        half = numpy_helper.from_array(numpy_helper.to_array(tensor).astype(np.float16), tensor.name + "_half")
        graph.initializer.remove(tensor)
        graph.initializer.append(half)
        casts.append(helper.make_node("Cast", [half.name], [tensor.name], to=TensorProto.FLOAT))
    for node in reversed(casts):
        graph.node.insert(0, node)


model = fold(sys.argv[1])
share_constants(model.graph)
halve_weights(model.graph)
onnx.checker.check_model(model)
onnx.save(model, sys.argv[2])
print(f"{len(model.graph.node)} nodes, {os.path.getsize(sys.argv[2]) / 1e6:.1f} MB")
