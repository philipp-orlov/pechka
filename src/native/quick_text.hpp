// The text of an argument of a quick way into a native (`script::Context::quick`) as bytes, when it is short or ASCII.
#pragma once

#include <cstddef>
#include <string_view>

#include "script/context.hpp"

namespace pechka {

/// ASCII text, without a copy when the engine has it as bytes. `ok` false: other text, or a long one that has to be copied.
class QuickAscii
{
public:
    QuickAscii(const script::Context::QuickCall& call, std::uint32_t i) noexcept
    {
        const char16_t* units;
        const char* bytes;
        std::size_t size;
        if (!call.text(i, units, bytes, size))
            return;
        char16_t all = 0;
        if (bytes) {
            for (std::size_t k = 0; k < size; ++k)
                all |= static_cast<unsigned char>(bytes[k]);
            view = {bytes, size};
        } else if (size <= sizeof room_) {
            for (std::size_t k = 0; k < size; ++k) {
                all |= units[k];
                room_[k] = char(units[k]);
            }
            view = {room_, size};
        } else {
            return;
        }
        ok = all < 0x80;
    }

    std::string_view view;
    bool ok = false;

private:
    char room_[512];
};

}  // namespace pechka
