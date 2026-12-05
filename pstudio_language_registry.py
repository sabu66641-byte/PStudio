"""Trusted, in-process language adapter registry for PStudio.

PS is the primary language. Additional language adapters are registered by
trusted PStudio code at startup; project files cannot load arbitrary plugins.
"""
from dataclasses import dataclass
from typing import Callable, Optional, Tuple


@dataclass(frozen=True)
class LanguageDescriptor:
    language_id: str
    display_name: str
    extensions: Tuple[str, ...]
    primary: bool
    capabilities: Tuple[str, ...]
    status: str = "available"

    def to_public_dict(self):
        return {
            "id": self.language_id,
            "name": self.display_name,
            "extensions": list(self.extensions),
            "primary": self.primary,
            "capabilities": list(self.capabilities),
            "status": self.status,
        }


@dataclass(frozen=True)
class LanguageAdapter:
    descriptor: LanguageDescriptor
    compile_source: Optional[Callable[[str, str], dict]] = None


class LanguageRegistryError(ValueError):
    pass


class LanguageRegistry:
    """Registry shared by project tooling and compiler API dispatch."""

    def __init__(self):
        self._by_id = {}
        self._by_extension = {}
        self._primary_id = None

    @staticmethod
    def _normalize_extension(extension):
        value = str(extension or "").strip().lower()
        if not value:
            raise LanguageRegistryError("言語拡張子が空です。")
        if not value.startswith("."):
            value = "." + value
        if any(char in value for char in ("/", "\\", "*")):
            raise LanguageRegistryError("言語拡張子の形式が不正です。")
        return value

    def register(self, adapter):
        if not isinstance(adapter, LanguageAdapter):
            raise LanguageRegistryError("LanguageAdapter が必要です。")
        descriptor = adapter.descriptor
        language_id = str(descriptor.language_id or "").strip().lower()
        if not language_id or not language_id.replace("-", "").replace("_", "").isalnum():
            raise LanguageRegistryError("language_id の形式が不正です。")
        if language_id in self._by_id:
            raise LanguageRegistryError("言語IDが重複しています: " + language_id)
        extensions = tuple(dict.fromkeys(
            self._normalize_extension(item) for item in descriptor.extensions
        ))
        if not extensions:
            raise LanguageRegistryError("少なくとも1つの拡張子が必要です。")
        for extension in extensions:
            owner = self._by_extension.get(extension)
            if owner:
                raise LanguageRegistryError(
                    "拡張子 " + extension + " は既に " + owner + " に登録されています。"
                )
        if descriptor.primary and self._primary_id is not None:
            raise LanguageRegistryError("主言語は1つだけ登録できます。")
        normalized = LanguageDescriptor(
            language_id=language_id,
            display_name=str(descriptor.display_name or language_id),
            extensions=extensions,
            primary=bool(descriptor.primary),
            capabilities=tuple(sorted(set(str(x) for x in descriptor.capabilities))),
            status=str(descriptor.status or "available"),
        )
        registered = LanguageAdapter(normalized, adapter.compile_source)
        self._by_id[language_id] = registered
        for extension in extensions:
            self._by_extension[extension] = language_id
        if normalized.primary:
            self._primary_id = language_id
        return registered

    def get(self, language_id):
        return self._by_id.get(str(language_id or "").strip().lower())

    def resolve(self, language_id=None, filename=None):
        explicit_id = str(language_id or "").strip().lower()
        by_id = self.get(explicit_id) if explicit_id else None
        if explicit_id and by_id is None:
            raise LanguageRegistryError("未登録の言語です: " + explicit_id)

        extension = ""
        if filename:
            normalized_name = str(filename).replace("\\", "/").rsplit("/", 1)[-1]
            if "." in normalized_name:
                extension = "." + normalized_name.rsplit(".", 1)[-1].lower()
        inferred_id = self._by_extension.get(extension) if extension else None
        if extension and inferred_id is None and not explicit_id:
            raise LanguageRegistryError(
                "この拡張子に対応する言語アダプターは登録されていません: " + extension
            )
        if by_id and inferred_id and by_id.descriptor.language_id != inferred_id:
            raise LanguageRegistryError(
                "指定された言語とファイル拡張子が一致しません。"
            )
        selected_id = explicit_id or inferred_id or self._primary_id
        if not selected_id:
            raise LanguageRegistryError("主言語が登録されていません。")
        adapter = self._by_id.get(selected_id)
        if adapter is None:
            raise LanguageRegistryError("未登録の言語です: " + selected_id)
        return adapter

    def compile(self, source, filename, language_id=None):
        adapter = self.resolve(language_id=language_id, filename=filename)
        if adapter.compile_source is None:
            raise LanguageRegistryError(
                adapter.descriptor.display_name + " のコンパイラはまだ接続されていません。"
            )
        result = adapter.compile_source(source, filename)
        if not isinstance(result, dict):
            raise LanguageRegistryError("言語アダプターは dict の結果を返す必要があります。")
        return adapter, result

    def public_descriptors(self):
        return [
            self._by_id[key].descriptor.to_public_dict()
            for key in sorted(
                self._by_id,
                key=lambda item: (
                    not self._by_id[item].descriptor.primary,
                    item,
                ),
            )
        ]
