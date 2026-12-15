<?php

namespace App\Http\Controllers;

use App\Http\Requests\StorePublicationRequest;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class PublicationController
{
    public function index(Request $request): JsonResponse
    {
        $page = $request->query('page', 1);
        $topic = $request->query('topic', '');

        return response()->json([
            'data' => [['id' => 1, 'title' => 'Harbour']],
            'page' => (int) $page,
            'topic' => (string) $topic,
        ]);
    }

    public function store(StorePublicationRequest $request): JsonResponse
    {
        return response()->json([
            'id' => 2,
            'draft' => true,
        ], 201);
    }

    public function show(int $publication): JsonResponse
    {
        return response()->json(['id' => $publication, 'title' => 'Harbour']);
    }

    public function update(Request $request, int $publication): JsonResponse
    {
        $request->validate([
            'title' => 'sometimes|string|max:120',
            'issue' => 'sometimes|integer|min:1',
        ]);

        return response()->json(['id' => $publication, 'updated' => true]);
    }

    public function destroy(int $publication): JsonResponse
    {
        return response()->json(['id' => $publication, 'deleted' => true]);
    }
}
