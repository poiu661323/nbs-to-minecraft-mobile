"""纯 Python 的 numpy 兼容层，只覆盖 nbtlib 真正用到的部分。

为什么要这个
------------
在部分 Android 设备上，numpy 的原生扩展（_multiarray_umath + OpenBLAS +
libgfortran）在初始化时会触发被 seccomp 拦截的系统调用，进程直接被 SIGSYS
杀死（退出码 159），而且不会留下任何 Python 异常信息。

nbtlib 用 numpy 的范围其实很小：ByteArray / IntArray / LongArray 三个标签类，
方法只有 zeros / asarray / frombuffer / copy / tolist / tobytes / byteswap / view。
真正的数值运算一次都没有。因此用一个纯 Python 的数组类顶替即可，
转换结果与原版完全一致，同时彻底去掉原生依赖。

用法：把本文件所在目录放进 PYTHONPATH 的最前面，`import numpy` 就会命中这里。
"""

from __future__ import annotations

import array as _array
import struct as _struct
import sys as _sys
import types as _types

__version__ = "0.0.0-pure"

# 与 numpy 语义一致的 dtype 名 → (python array typecode, itemsize, struct format)
_DTYPES = {
    "b": ("b", 1, "b"), "B": ("B", 1, "B"),
    "i2": ("h", 2, "h"), "u2": ("H", 2, "H"),
    "i4": ("i", 4, "i"), "u4": ("I", 4, "I"),
    "i8": ("q", 8, "q"), "u8": ("Q", 8, "Q"),
    "f4": ("f", 4, "f"), "f8": ("d", 8, "d"),
}

# numpy 常见别名
_ALIAS = {
    "int8": "b", "uint8": "B",
    "int16": "i2", "uint16": "u2",
    "int32": "i4", "uint32": "u4",
    "int64": "i8", "uint64": "u8",
    "float32": "f4", "float64": "f8",
    "byte": "b", "ubyte": "B",
}


class dtype:
    """只表达 nbtlib 需要的属性：字符码、itemsize、字节序。"""

    def __init__(self, spec):
        if isinstance(spec, dtype):
            self._spec = spec._spec
        else:
            self._spec = str(spec)
        self.str = self._spec
        raw = self._spec
        body = raw[1:] if raw[:1] in ("<", ">", "=", "|") else raw
        self.byteorder = raw[0] if raw[:1] in ("<", ">", "=", "|") else "="
        code = _ALIAS.get(body, body)
        if code not in _DTYPES:
            raise ValueError("不支持的 dtype: %r" % (spec,))
        self.char = code
        self.itemsize = _DTYPES[code][1]
        self.name = code
        self._fmt = _DTYPES[code][2]

    def __eq__(self, other):
        return isinstance(other, dtype) and other._spec == self._spec

    def __hash__(self):
        return hash(self._spec)

    def __repr__(self):
        return "dtype('%s')" % self._spec

    def __str__(self):
        return self._spec

    def newbyteorder(self, order="S"):
        if order in ("S", "="):
            return dtype(self._spec)
        return dtype(order + self._spec.lstrip("<>="))


class ndarray:
    """极简 ndarray：内部用 array.array 存数据，只实现 nbtlib 用到的接口。"""

    def __init__(self, values=None, dt=None, byteorder=None):
        # nbtlib 的 Array.__new__ 会把 byteorder 透传进来，这里接受并忽略：
        # 字节序在 frombuffer/asarray 时已经固化到 dtype 上了。
        #
        # 关键：nbtlib 的数组标签走 ``np.asarray(v, dtype).view(cls)`` 构造，
        # 但 Python 随后仍会调用本 __init__，若照常覆盖就会把 dtype 重置成
        # 默认的 'b'（int8）。IntArray/LongArray 保存时就会按 int8 编码，
        # 超过 127 的坐标直接报 "signed char is greater than maximum"。
        # 因此已经由 view()/__new__ 填好字段的实例直接跳过初始化。
        if getattr(self, "_dt", None) is not None and "_buf" in self.__dict__:
            return
        self._dt = dt if isinstance(dt, dtype) else dtype(dt or "b")
        data = list(values) if values is not None else []
        self._buf = _array.array(_DTYPES[self._dt.char][0])
        self._buf.extend(self._coerce(v) for v in data)

    # ---- 构造辅助 ----

    def _coerce(self, value):
        if self._dt.char in ("f4", "f8"):
            return float(value)
        return int(value)

    @classmethod
    def _wrap(cls, buf, dt):
        obj = cls.__new__(cls)
        obj._buf = buf
        obj._dt = dt
        return obj

    # ---- 属性 ----

    @property
    def dtype(self):
        return self._dt

    @property
    def itemsize(self):
        return self._dt.itemsize

    @property
    def nbytes(self):
        return len(self._buf) * self._dt.itemsize

    # ---- 序列协议 ----

    def __len__(self):
        return len(self._buf)

    def __iter__(self):
        return iter(self._buf)

    def __getitem__(self, index):
        if isinstance(index, slice):
            return ndarray._wrap(self._buf[index], self._dt)
        return self._buf[index]

    def __setitem__(self, index, value):
        if isinstance(index, slice):
            self._buf[index] = _array.array(
                _DTYPES[self._dt.char][0], [self._coerce(v) for v in value])
        else:
            self._buf[index] = self._coerce(value)

    def __repr__(self):
        return "array(%s)" % list(self._buf)

    # ---- nbtlib 用到的方法 ----

    def view(self, cls):
        """模拟 ndarray.view(cls)：返回同数据的 cls 实例（cls 继承 ndarray）。

        不能用 cls.__new__(cls) —— nbtlib 的 Array.__new__ 又会调用 np.zeros().view()，
        会无限递归。这里绕过 __new__，直接从 object 建实例后填字段。
        """
        if cls is ndarray or issubclass(cls, ndarray):
            obj = object.__new__(cls)
            obj._buf = self._buf
            obj._dt = self._dt
            return obj
        return self

    def tobytes(self):
        # 按 dtype 的字节序逐个打包，保证写进文件的字节正确
        order = ">" if self._dt.byteorder == ">" else "<"
        code = _DTYPES[self._dt.char][2]
        return b"".join(_struct.pack(order + code, v) for v in self._buf)

    def tolist(self):
        return list(self._buf)

    def byteswap(self):
        order = "<" if self._dt.byteorder == ">" else ">"
        swapped = _array.array(_DTYPES[self._dt.char][0], self._buf)
        swapped.byteswap()
        return ndarray._wrap(swapped, dtype(order + self._dt.char))

    def copy(self):
        return ndarray._wrap(_array.array(_DTYPES[self._dt.char][0], self._buf), self._dt)

    def all(self):
        return all(self._buf)


def _pack(order, dt, value):
    code = _DTYPES[dt.char][2]
    size = dt.itemsize
    if order == ">":
        return _struct.pack(">" + code, value)
    return _struct.pack("<" + code, value)


# ---------------------------------------------------------------- 构造函数

def zeros(shape, spec=None, **kwargs):
    count = shape[0] if isinstance(shape, (tuple, list)) else int(shape)
    dt = dtype(spec) if spec is not None else dtype("f8")
    return ndarray._wrap(
        _array.array(_DTYPES[dt.char][0], [0] * count), dt)


def empty(shape, spec=None, **kwargs):
    return zeros(shape, spec, **kwargs)


def asarray(values, spec=None, **kwargs):
    if isinstance(values, ndarray):
        return values if spec is None else _cast(values, dtype(spec))
    dt = dtype(spec) if spec is not None else dtype("i8")
    return ndarray(values, dt)


def array(values, spec=None, **kwargs):
    return asarray(values, spec, **kwargs)


def frombuffer(data, spec=None, **kwargs):
    """把字节串解释成数组。"""
    dt = dtype(spec) if spec is not None else dtype("b")
    code = _DTYPES[dt.char][2]
    count = len(data) // dt.itemsize
    order = ">" if dt.byteorder == ">" else "<"
    values = [
        _struct.unpack_from(order + code, data, i * dt.itemsize)[0]
        for i in range(count)
    ]
    return ndarray(values, dt)


def _cast(values, dt):
    return ndarray(list(values), dt)


def copy(values):
    return values.copy() if isinstance(values, ndarray) else asarray(values)


def ndim(a):
    return 1


def shape(a):
    return (len(a),)


def all(values):
    return all(values)


def isnat(value):  # 供个别版本探测用
    return False


# 常见标量类型名（nbtlib 只是引用，不做运算）
int8 = int
int16 = int
int32 = int
int64 = int
uint8 = int
uint16 = int
uint32 = int
uint64 = int
float32 = float
float64 = float
bool_ = bool
object_ = object
number = (int, float)


def __getattr__(name):
    """未知属性返回一个惰性占位，避免 import 期就失败。

    真正调用到时才报错，比整个模块 import 失败更容易定位问题。
    """
    raise AttributeError("numpy 兼容层未实现: %s" % name)
