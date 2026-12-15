<?php

namespace app\controller;

use think\Request;

class Catalog
{
    public function summary()
    {
        return json(['stats' => ['available' => true, 'titles' => 1]]);
    }

    public function lookup(Request $request)
    {
        $field = $request->get('field', 'title');

        return json([$field => $request->get($field)]);
    }
}
