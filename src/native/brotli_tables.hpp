// Copyright (c) 2026 Philipp Orlov
// SPDX-License-Identifier: Apache-2.0

// What the encoder and the decoder of Brotli share: the codes of lengths and distances (RFC 7932, sections 4 to 6), and what they
// take from the Brotli library.
#pragma once

#include <array>
#include <cstddef>
#include <cstdint>

extern "C" {
/// The library's own (common/dictionary.h, common/transform.h, common/context.h), which it exports and has no public header for.
struct BrotliDictionary
{
    std::uint8_t size_bits_by_length[32];
    std::uint32_t offsets_by_length[32];
    std::size_t data_size;
    const std::uint8_t* data;
};
struct BrotliTransforms;
const BrotliDictionary* BrotliGetDictionary(void);
const BrotliTransforms* BrotliGetTransforms(void);
int BrotliTransformDictionaryWord(std::uint8_t* dst, const std::uint8_t* word, int len, const BrotliTransforms* transforms, int transform_idx);
extern const std::uint8_t _kBrotliContextLookupTable[2048];
}

namespace pechka::brotli {

/// A code with extra bits: the first value of it, and how many bits say how far it is from that.
struct Range
{
    std::uint32_t base;
    std::uint8_t bits;
};
inline constexpr Range kInsert[24] = {{0, 0},   {1, 0},   {2, 0},   {3, 0},   {4, 0},   {5, 0},   {6, 1},    {8, 1},    {10, 2},   {14, 2},    {18, 3},    {26, 3},
                                      {34, 4},  {50, 4},  {66, 5},  {98, 5},  {130, 6}, {194, 7}, {322, 8},  {578, 9},  {1090, 10}, {2114, 12}, {6210, 14}, {22594, 24}};
inline constexpr Range kCopy[24] = {{2, 0},   {3, 0},   {4, 0},   {5, 0},   {6, 0},   {7, 0},    {8, 0},    {9, 0},    {10, 1},  {12, 1},  {14, 2},    {18, 2},
                                    {22, 3},  {30, 3},  {38, 4},  {54, 4},  {70, 5},  {102, 5},  {134, 6},  {198, 7},  {326, 8}, {582, 9}, {1094, 10}, {2118, 24}};
inline constexpr Range kBlockCount[26] = {{1, 2},   {5, 2},   {9, 2},   {13, 2},  {17, 3},  {25, 3},  {33, 3},  {41, 3},   {49, 4},   {65, 4},    {81, 4},    {97, 4},     {113, 5},
                                          {145, 5}, {177, 5}, {209, 5}, {241, 6}, {305, 6}, {369, 7}, {497, 8}, {753, 9}, {1265, 10}, {2289, 11}, {4337, 12}, {8433, 13}, {16625, 24}};
/// By the upper bits of a command: the first code of the insert length and of the copy length. The first two say the last distance.
inline constexpr std::uint8_t kInsertCell[11] = {0, 0, 0, 0, 8, 8, 0, 16, 8, 16, 16};
inline constexpr std::uint8_t kCopyCell[11] = {0, 8, 0, 8, 0, 8, 16, 0, 16, 8, 16};
inline constexpr unsigned kCommands = 704;
/// The order in which the lengths of the code of code lengths come.
inline constexpr std::uint8_t kLengthOrder[18] = {1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15};
/// What a distance code below 16 means: which of the last four distances, and what is added to it.
inline constexpr std::int8_t kNearOf[16] = {0, 1, 2, 3, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1};
inline constexpr std::int8_t kNearBy[16] = {0, 0, 0, 0, -1, 1, -2, 2, -3, 3, -1, 1, -2, 2, -3, 3};

/// The context of the distance after a copy of so many bytes.
constexpr unsigned distanceContext(std::uint32_t copy) noexcept { return copy > 4 ? 3 : copy - 2; }

}  // namespace pechka::brotli
