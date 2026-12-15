<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class ReportController
{
    public function overview(): JsonResponse
    {
        return response()->json(['stats' => ['publications' => 1, 'ready' => true]]);
    }

    public function lookup(Request $request): JsonResponse
    {
        $field = $request->query('field', 'topic');

        return response()->json([$field => $request->query($field)]);
    }

    public function status(): JsonResponse
    {
        return response()->json(['ready' => true]);
    }
}
